"""The supplier layout library: matching, learning, relearning and marking.

One document at a time this module answers three questions:

- *Have we seen this supplier's layout before?* (`find_matching_layout`) —
  asked before the generic LLM prompt is spent, gated on five samples.
- *Count this document toward its supplier's layout* (`record_sample`) —
  called by the upload pipeline for every extraction, matched or not.
- *Teach / refresh a layout on purpose* (`mark_document_layout`,
  `relearn_layout`) — the clerk-driven paths behind the settings screen.
"""

from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.documents.extractors.errors import ExtractionError
from apps.documents.extractors.layout import (
    LAYOUT_MATCH_THRESHOLD,
    MIN_LEARNED_SAMPLES,
    fingerprint_hash,
    layout_similarity,
    supplier_key,
    supplier_name_for,
)
from apps.documents.extractors.pdf_source import PdfTextSource
from apps.documents.models import Document, ExtractionRun, SupplierLayout

# Relearning re-examines at most this many stored documents; a layout with
# more history than this is already well sampled.
RELEARN_SAMPLE_LIMIT = 50


def find_matching_layout(workspace, document_type: str, fingerprint: dict):
    """The earned layout for this structure, or None.

    Only layouts with at least ``MIN_LEARNED_SAMPLES`` samples may steer an
    extraction. Ties break toward the layout with more samples, then the
    older row, so two clerks are offered the same prompt for the same PDF.
    """
    if workspace is None or not fingerprint.get("anchors"):
        return None
    best: tuple[SupplierLayout, Decimal] | None = None
    for layout in SupplierLayout.objects.filter(
        workspace=workspace,
        document_type=document_type,
        sample_count__gte=MIN_LEARNED_SAMPLES,
    ):
        similarity = layout_similarity(fingerprint, layout.layout_fingerprint)
        if similarity < LAYOUT_MATCH_THRESHOLD:
            continue
        if best is None or (similarity, layout.sample_count, -layout.pk) > (
            best[1],
            best[0].sample_count,
            -best[0].pk,
        ):
            best = (layout, similarity)
    return best


def layout_hints(layout: SupplierLayout) -> dict:
    """What the LLM extractor needs to read this supplier's documents."""
    return {
        "supplier_name": layout.supplier_name,
        "document_type": layout.document_type,
        "anchors": list(layout.layout_fingerprint.get("anchors") or []),
        "sample_count": layout.sample_count,
    }


def _count_sample(layout: SupplierLayout, similarity: Decimal) -> None:
    """Fold one more document into a layout's running mean similarity."""
    count = layout.sample_count
    if count:
        layout.confidence = ((layout.confidence * count) + similarity) / (count + 1)
    else:
        layout.confidence = similarity
    layout.sample_count = count + 1
    layout.last_seen_at = timezone.now()
    layout.save(update_fields=["sample_count", "confidence", "last_seen_at", "updated_at"])


def record_sample(
    *,
    workspace,
    document_type: str,
    values: dict,
    fingerprint: dict,
    run: ExtractionRun,
) -> SupplierLayout | None:
    """Count one extraction toward its supplier's layout.

    A run the matcher stamped (similarity set) increments the layout it
    used. A run a clerk stamped by hand (similarity unset) was already
    counted when the layout was marked, so it is not counted twice. Any
    other run joins the layout for its supplier and structure when one is
    similar enough, or starts a new row at one sample.
    """
    if workspace is None or not fingerprint.get("anchors"):
        return None
    if run.supplier_layout_id is not None:
        if run.layout_similarity is None:
            return run.supplier_layout
        with transaction.atomic():
            layout = SupplierLayout.objects.select_for_update().get(pk=run.supplier_layout_id)
            _count_sample(layout, Decimal(run.layout_similarity))
        return layout

    supplier_name = supplier_name_for(document_type, values)
    if supplier_name is None:
        return None
    key = supplier_key(supplier_name)
    with transaction.atomic():
        for layout in SupplierLayout.objects.select_for_update().filter(
            workspace=workspace,
            document_type=document_type,
            supplier_key=key,
        ):
            similarity = layout_similarity(fingerprint, layout.layout_fingerprint)
            if similarity >= LAYOUT_MATCH_THRESHOLD:
                _count_sample(layout, similarity)
                return layout
        return SupplierLayout.objects.create(
            workspace=workspace,
            supplier_name=supplier_name,
            supplier_key=key,
            document_type=document_type,
            layout_fingerprint=fingerprint,
            fingerprint_hash=fingerprint_hash(fingerprint),
            sample_count=1,
            confidence=Decimal("1.0000"),
            last_seen_at=timezone.now(),
        )


def _run_values(run: ExtractionRun) -> dict:
    return {
        name: field.get("value") if isinstance(field, dict) else None
        for name, field in (run.fields or {}).items()
    }


def _fingerprint_for_document(document: Document) -> dict:
    from apps.documents.extractors.layout import layout_fingerprint

    try:
        pages = PdfTextSource(document.file.path).pages()
    except (ExtractionError, FileNotFoundError, ValueError) as exc:
        raise ValidationError(
            {"document": "This document's file could not be read to learn its layout."}
        ) from exc
    return layout_fingerprint(pages)


def mark_document_layout(*, workspace, document: Document) -> SupplierLayout:
    """Learn a layout from one filed document, at a clerk's direction.

    The document's latest extraction is stamped with the layout (without a
    similarity, which is how a manual stamp is told from a matcher stamp),
    so the Verify page can show the badge immediately; the sample that
    created the row is the document itself.
    """
    run = document.extraction_runs.first()
    if run is None:
        raise ValidationError({"document": "This document has no extraction to learn from."})
    if run.supplier_layout_id is not None:
        return run.supplier_layout

    supplier_name = supplier_name_for(document.document_type, _run_values(run))
    if supplier_name is None:
        raise ValidationError(
            {
                "document": (
                    "This extraction does not name a supplier (shipper), so there "
                    "is nothing to learn a layout for."
                )
            }
        )
    fingerprint = _fingerprint_for_document(document)
    if not fingerprint.get("anchors"):
        raise ValidationError({"document": "No layout headings could be read from this document."})

    key = supplier_key(supplier_name)
    with transaction.atomic():
        for layout in SupplierLayout.objects.select_for_update().filter(
            workspace=workspace,
            document_type=document.document_type,
            supplier_key=key,
        ):
            similarity = layout_similarity(fingerprint, layout.layout_fingerprint)
            if similarity >= LAYOUT_MATCH_THRESHOLD:
                # Stamp only: the upload that filed this document already
                # counted it toward the layout, so counting again here
                # would credit one document twice.
                run.supplier_layout = layout
                run.layout_similarity = similarity
                run.save(update_fields=["supplier_layout", "layout_similarity"])
                return layout
        layout = SupplierLayout.objects.create(
            workspace=workspace,
            supplier_name=supplier_name,
            supplier_key=key,
            document_type=document.document_type,
            layout_fingerprint=fingerprint,
            fingerprint_hash=fingerprint_hash(fingerprint),
            sample_count=1,
            confidence=Decimal("1.0000"),
            last_seen_at=timezone.now(),
        )
        run.supplier_layout = layout
        run.layout_similarity = None
        run.save(update_fields=["supplier_layout", "layout_similarity"])
        return layout


def relearn_layout(layout: SupplierLayout) -> dict:
    """Refresh a layout's confidence from the documents filed under it.

    Every document in the workspace whose latest extraction names this
    supplier (or already carries this layout) is re-read and re-extracted
    in memory; the ones whose structure still clears the threshold are the
    samples the confidence is recomputed from. Stored extraction runs are
    left untouched — relearning judges the layout, it does not rewrite
    evidence clerks may already have reviewed.
    """
    from apps.documents.extractors.layout import layout_fingerprint
    from apps.documents.services.pipeline import extract_document

    hints = layout_hints(layout)
    documents = (
        Document.objects.filter(
            shipment__workspace=layout.workspace,
            document_type=layout.document_type,
        )
        .select_related("shipment")
        .order_by("-uploaded_at", "-pk")[:RELEARN_SAMPLE_LIMIT]
    )
    reexamined = 0
    similarities: list[Decimal] = []
    for document in documents:
        run = document.extraction_runs.first()
        if run is None:
            continue
        is_sample = run.supplier_layout_id == layout.pk or (
            supplier_key(supplier_name_for(document.document_type, _run_values(run)) or "")
            == layout.supplier_key
        )
        if not is_sample:
            continue
        reexamined += 1
        try:
            pages = PdfTextSource(document.file.path).pages()
        except (ExtractionError, FileNotFoundError, ValueError):
            continue
        similarity = layout_similarity(layout_fingerprint(pages), layout.layout_fingerprint)
        if similarity < LAYOUT_MATCH_THRESHOLD:
            continue
        # The re-extraction itself: same layout-specific path a new upload
        # would take. Its values are not persisted (see docstring); what
        # matters here is that the document still reads as decided.
        extract_document(
            document.file.path,
            document.document_type,
            document_id=str(document.pk),
            workspace=layout.workspace,
            layout_hints=hints,
        )
        similarities.append(similarity)

    with transaction.atomic():
        fresh = SupplierLayout.objects.select_for_update().get(pk=layout.pk)
        if similarities:
            fresh.confidence = (sum(similarities) / len(similarities)).quantize(Decimal("0.0001"))
            fresh.sample_count = len(similarities)
        else:
            # No filed document reads as this layout any more; the prior is
            # the honest place to put it back to.
            fresh.confidence = Decimal("0.5000")
        fresh.save(update_fields=["confidence", "sample_count", "updated_at"])
    return {
        "layout": fresh,
        "samples_reexamined": reexamined,
        "samples_matched": len(similarities),
    }
