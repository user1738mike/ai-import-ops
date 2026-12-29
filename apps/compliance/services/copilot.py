"""The reconciliation copilot: which side of a conflict a workspace keeps.

Phase 2's recommendation engine answers "what can be checked about this value?"
(an ISO 6346 check digit, the only ten-digit HS code). This one answers a
different question: *for this importer, this supplier and this HS code, which
document has this team historically kept?* — and it refuses to answer until there
is enough history to be worth calling a pattern.

Two kinds of evidence, and both are cited in the reasons the clerk reads:

- **Pattern library.** Every clerk disagreement recorded through
  ``flag-pattern`` is a row: this pair of documents, this field, this context,
  one kept and one overruled. A row needs ``MIN_PATTERN_SAMPLES`` recorded
  decisions before the copilot will act on it, and its confidence is a smoothed
  share (``sample_count / (sample_count + disagreements + 2)``) so two sightings
  never look like twenty.
- **Internal consistency.** Arithmetic that must balance and plausibility bounds
  on each document's own extraction (see ``consistency.py``). These decide
  ``weaker_document`` and move the confidence a little, because "this invoice
  fails its own maths" is evidence about the witness, not about the pattern.

Nothing here is model-generated: no LLM is consulted, and a conflict the library
says nothing about returns ``recommended_document_type = None`` with confidence
``0.00`` — the caller falls back to asking the clerk.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.compliance.models import (
    PatternFlag,
    PatternLibraryEntry,
)
from apps.compliance.services.consistency import consistency_report, field_values
from apps.documents.taxonomy import document_type_label
from apps.shipments.models import Shipment

#: Recorded decisions required before the copilot will recommend a source.
MIN_PATTERN_SAMPLES = 5

#: How much the internal checks may move a pattern's own confidence.
CLEAN_CANDIDATE_BONUS = Decimal("0.05")
WEAK_CANDIDATE_PENALTY = Decimal("0.20")


class PatternError(ValueError):
    """A flag that cannot be recorded, with the reason why."""


@dataclass(frozen=True)
class CopilotRecommendation:
    """What the copilot would accept, why, and which side looks weaker."""

    recommended_document_type: str | None
    confidence: Decimal
    reasons: list[str] = field(default_factory=list)
    weaker_document: str | None = None
    sample_count: int = 0
    pattern: dict[str, Any] | None = None
    consistency: dict[str, dict[str, Any]] = field(default_factory=dict)

    def as_payload(self, finding: dict[str, Any]) -> dict[str, Any]:
        return {
            "finding_key": finding.get("finding_key"),
            "field_name": finding.get("field_name"),
            "documents": list(finding.get("documents") or []),
            "recommended_document_type": self.recommended_document_type,
            # A ratio travels as a string, so no float ever decides what a
            # clerk is shown or what "accept recommended" means.
            "confidence": format(self.confidence.quantize(Decimal("0.01")), "f"),
            "reasons": list(self.reasons),
            "weaker_document": self.weaker_document,
            "sample_count": self.sample_count,
            "min_samples": MIN_PATTERN_SAMPLES,
            "pattern": self.pattern,
            "consistency": self.consistency,
            "generated_at": timezone.now(),
        }


def _label(document_type: str) -> str:
    return document_type_label(document_type) or document_type


def _supplier_name(shipment: Shipment) -> str:
    """The supplier the packet names, when the documents agree on one."""
    for document in shipment.documents.all():
        run = document.extraction_runs.order_by("-created_at", "-pk").first()
        if run is None:
            continue
        value = field_values(run).get("shipper_name")
        if value:
            return value.strip()
    return ""


def _ten_digit(raw: object) -> str:
    candidate = str(raw or "").strip()
    return candidate if len(candidate) == 10 and candidate.isdigit() else ""


def _hs_code(shipment: Shipment, finding: dict[str, Any]) -> str:
    """The HS code this conflict sits under.

    A finding about a value carries no HS code of its own, so the packet is asked;
    the code is context for the shipment's pattern, not for this one field.
    """
    for raw in (finding.get("values") or {}).values():
        code = _ten_digit(raw)
        if code:
            return code
    for document in shipment.documents.all():
        run = document.extraction_runs.order_by("-created_at", "-pk").first()
        if run is None:
            continue
        code = _ten_digit(field_values(run).get("hs_code"))
        if code:
            return code
    return ""


def pattern_context(shipment: Shipment, finding: dict[str, Any]) -> dict[str, str]:
    """The context a pattern row is keyed by."""
    return {
        "importer_name": shipment.importer_name or "",
        "supplier_name": _supplier_name(shipment),
        "hs_code": _hs_code(shipment, finding),
        "field_name": str(finding.get("field_name") or ""),
    }


def context_applies(entry: PatternLibraryEntry, context: dict[str, str]) -> bool:
    """A row applies when every context key it names matches this shipment.

    Blank keys are wildcards — a row recorded before a supplier was known still
    counts, it is just less specific than one that names the supplier.
    """
    if entry.importer_name and entry.importer_name != context["importer_name"]:
        return False
    if entry.supplier_name:
        if not context["supplier_name"] or entry.supplier_name != context["supplier_name"]:
            return False
    if entry.hs_code:
        if not context["hs_code"] or entry.hs_code != context["hs_code"]:
            return False
    return True


def _matching_entries(
    documents: list[str],
    context: dict[str, str],
) -> list[tuple[int, PatternLibraryEntry]]:
    """Rows that describe this exact pair, ranked by how specific they are.

    A row may leave the supplier or the HS code blank; it then applies to any
    value of that key, which is useful but weaker evidence than a row that names
    both. Rows whose context disagrees with this shipment never apply.
    """
    if len(documents) != 2:
        return []
    pair = set(documents)
    candidates: list[tuple[int, PatternLibraryEntry]] = []
    queryset = PatternLibraryEntry.objects.filter(field_name=context["field_name"])
    for entry in queryset:
        if entry.document_type == entry.usually_correct_document_type:
            continue
        if {entry.document_type, entry.usually_correct_document_type} != pair:
            continue
        if not context_applies(entry, context):
            continue
        specificity = sum(
            1 for key in ("importer_name", "supplier_name", "hs_code") if getattr(entry, key)
        )
        candidates.append((specificity, entry))
    candidates.sort(key=lambda item: (-item[0], -item[1].sample_count, item[1].pk))
    return candidates


def _consistency_for(shipment: Shipment, documents: list[str]) -> dict[str, dict[str, Any]]:
    """The latest extraction's internal checks, per document in the conflict."""
    report: dict[str, dict[str, Any]] = {}
    for document_type in documents:
        document = (
            shipment.documents.filter(document_type=document_type)
            .order_by("-uploaded_at", "-pk")
            .first()
        )
        run = document.extraction_runs.order_by("-created_at", "-pk").first() if document else None
        report[document_type] = consistency_report(run)
    return report


def _weaker_document(documents: list[str], consistency: dict[str, dict[str, Any]]) -> str | None:
    if len(documents) != 2:
        return None
    failed = {
        document: int(consistency.get(document, {}).get("failed", 0)) for document in documents
    }
    first, second = documents
    if failed[first] == failed[second]:
        return None
    return first if failed[first] > failed[second] else second


def _clamp(value: Decimal) -> Decimal:
    return max(Decimal("0"), min(Decimal("1"), value))


def recommend_for_finding(
    shipment: Shipment,
    finding: dict[str, Any],
) -> CopilotRecommendation:
    """The copilot's answer for one finding, with the evidence it used."""
    documents = [str(document) for document in finding.get("documents") or []]
    consistency = _consistency_for(shipment, documents)
    weaker = _weaker_document(documents, consistency)

    if len(documents) != 2:
        return CopilotRecommendation(
            recommended_document_type=None,
            confidence=Decimal("0"),
            reasons=[
                "This finding is not a two-document conflict, so there is no source to "
                "recommend: repair the packet instead.",
            ],
            weaker_document=weaker,
            consistency=consistency,
        )

    context = pattern_context(shipment, finding)
    matches = _matching_entries(documents, context)
    if not matches:
        return CopilotRecommendation(
            recommended_document_type=None,
            confidence=Decimal("0"),
            reasons=[
                f"No recorded decisions for {context['field_name'].replace('_', ' ')} "
                f"between {_label(documents[0])} and {_label(documents[1])} "
                f"for {context['importer_name'] or 'this importer'} yet.",
                f"The copilot needs {MIN_PATTERN_SAMPLES} recorded decisions before it "
                "will recommend a source; accept one side or flag the pattern to teach it.",
            ],
            weaker_document=weaker,
            sample_count=0,
            consistency=consistency,
        )

    _specificity, entry = matches[0]
    pattern_payload = {
        "importer_name": entry.importer_name,
        "supplier_name": entry.supplier_name,
        "hs_code": entry.hs_code,
        "field_name": entry.field_name,
        "document_type": entry.document_type,
        "usually_correct_document_type": entry.usually_correct_document_type,
        "sample_count": entry.sample_count,
        "disagreement_count": entry.disagreement_count,
        "confidence": format(entry.confidence.quantize(Decimal("0.01")), "f"),
    }

    if entry.sample_count < MIN_PATTERN_SAMPLES:
        return CopilotRecommendation(
            recommended_document_type=None,
            confidence=Decimal("0"),
            reasons=[
                f"{_label(entry.usually_correct_document_type)} has been kept over "
                f"{_label(entry.document_type)} for this field {entry.sample_count} "
                f"time{'s' if entry.sample_count != 1 else ''} before.",
                f"That is below the {MIN_PATTERN_SAMPLES} decisions this copilot needs "
                "before it recommends a source; the card falls back to asking you.",
            ],
            weaker_document=weaker,
            sample_count=entry.sample_count,
            pattern=pattern_payload,
            consistency=consistency,
        )

    recommended = entry.usually_correct_document_type
    other = entry.document_type
    recommended_failed = int(consistency.get(recommended, {}).get("failed", 0))
    other_failed = int(consistency.get(other, {}).get("failed", 0))

    reasons = [
        f"{_label(recommended)} has been the kept source for "
        f"{context['field_name'].replace('_', ' ') or 'this field'} "
        f"{entry.sample_count} time{'s' if entry.sample_count != 1 else ''} "
        f"for {context['importer_name'] or 'this importer'}"
        + (f" ({context['hs_code']})" if context["hs_code"] else "")
        + ".",
        f"{_label(entry.document_type)} was overruled in those decisions"
        + (
            f", and {entry.disagreement_count} later decision"
            f"{'s' if entry.disagreement_count != 1 else ''} has gone the other way."
            if entry.disagreement_count
            else "."
        ),
    ]

    adjustment = Decimal("0")
    if recommended_failed < other_failed:
        adjustment = CLEAN_CANDIDATE_BONUS
        reasons.append(
            (
                f"{_label(recommended)} fails none of its own internal checks while "
                f"{_label(other)} fails {other_failed}."
            )
            if recommended_failed == 0
            else (
                f"{_label(recommended)} fails {recommended_failed} internal "
                f"check{'s' if recommended_failed != 1 else ''} against {other_failed} "
                f"for {_label(other)}."
            )
        )
    elif recommended_failed > other_failed:
        adjustment = -WEAK_CANDIDATE_PENALTY
        reasons.append(
            f"Confidence is reduced: {_label(recommended)} fails {recommended_failed} of its "
            f"own internal checks against {other_failed} for {_label(other)}."
        )
    else:
        reasons.append(
            "Neither document breaks its own internal checks."
            if recommended_failed == 0 and other_failed == 0
            else (
                f"Both documents fail {recommended_failed} internal check"
                f"{'s' if recommended_failed != 1 else ''}, so the checks do not separate them."
            )
        )

    for document_type in (recommended, other):
        failure = (consistency.get(document_type, {}).get("failures") or [None])[0]
        if failure:
            reasons.append(f"{_label(document_type)}: {failure}")

    confidence = _clamp(entry.confidence + adjustment).quantize(Decimal("0.01"))
    reasons.append(
        f"Confidence {format(confidence, 'f')} combines {entry.sample_count} recorded "
        "decision"
        f"{'s' if entry.sample_count != 1 else ''}"
        + (f" (pattern confidence {format(entry.confidence, 'f')})" if adjustment else "")
        + " with the internal checks."
    )

    if weaker is not None:
        reasons.append(
            f"{_label(weaker)} is the weaker witness here: "
            f"{int(consistency.get(weaker, {}).get('failed', 0))} internal "
            f"failure{'s' if int(consistency.get(weaker, {}).get('failed', 0)) != 1 else ''}."
        )

    return CopilotRecommendation(
        recommended_document_type=recommended,
        confidence=confidence,
        reasons=reasons,
        weaker_document=weaker,
        sample_count=entry.sample_count,
        pattern=pattern_payload,
        consistency=consistency,
    )


def record_pattern_flag(
    shipment: Shipment,
    finding: dict[str, Any],
    *,
    correct_document_type: str,
    note: str = "",
    actor=None,
    recommendation: CopilotRecommendation | None = None,
) -> tuple[PatternFlag, PatternLibraryEntry]:
    """Record what a clerk says is right, and teach the library.

    The clerk's pick becomes evidence: its row gains a sample, the row that
    claimed the other side (when one exists) gains a disagreement, so a pattern
    that keeps losing can be outranked without any history being deleted.
    """
    documents = [str(document) for document in finding.get("documents") or []]
    if len(documents) != 2:
        raise PatternError(
            "A pattern is a claim about which of two documents is right; this finding "
            "does not name exactly two."
        )
    if correct_document_type not in documents:
        raise PatternError(
            "The pattern has to name one of the two documents in the conflict: "
            + ", ".join(documents)
            + "."
        )
    overruled = next(document for document in documents if document != correct_document_type)
    context = pattern_context(shipment, finding)
    if not context["field_name"]:
        raise PatternError("This finding has no field name, so there is no pattern to learn.")

    recommended = recommendation.recommended_document_type if recommendation else None
    now = timezone.now()

    with transaction.atomic():
        entry, _created = PatternLibraryEntry.objects.select_for_update().get_or_create(
            importer_name=context["importer_name"],
            supplier_name=context["supplier_name"],
            hs_code=context["hs_code"],
            field_name=context["field_name"],
            document_type=overruled,
            usually_correct_document_type=correct_document_type,
            defaults={"last_seen_at": now},
        )
        entry.sample_count += 1
        entry.last_seen_at = now
        entry.confidence = PatternLibraryEntry.smoothed_confidence(
            entry.sample_count, entry.disagreement_count
        )
        entry.save(update_fields=["sample_count", "last_seen_at", "confidence"])

        if recommended and recommended != correct_document_type:
            # The copilot was wrong here: lower every row that made it confident,
            # including the less specific ones that also applied.
            losing = PatternLibraryEntry.objects.select_for_update().filter(
                field_name=context["field_name"],
                document_type=correct_document_type,
                usually_correct_document_type=recommended,
            )
            for row in losing:
                if not context_applies(row, context):
                    continue
                row.disagreement_count += 1
                row.confidence = PatternLibraryEntry.smoothed_confidence(
                    row.sample_count, row.disagreement_count
                )
                row.save(update_fields=["disagreement_count", "confidence"])

        flag = PatternFlag.objects.create(
            shipment=shipment,
            finding_key=str(finding.get("finding_key") or ""),
            field_name=context["field_name"],
            documents=documents,
            correct_document_type=correct_document_type,
            recommended_document_type=recommended or "",
            agreed=bool(recommended) and recommended == correct_document_type,
            note=note.strip()[:2000],
            pattern_entry=entry,
            flagged_by=actor,
            flagged_at=now,
        )

    return flag, entry
