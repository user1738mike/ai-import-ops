"""Turn an email into inbox rows, a match, or a draft shipment.

One place decides what happens to a message, so the IMAP poller, the forwarding
webhook, and the management command cannot disagree about it:

    store  → classify every attachment → look for an owner
           → attach when a shipment was found, or open a reviewed draft when a
             confident classification has nobody to belong to
           → otherwise leave it for a clerk, with the suggestion attached

Every decision leaves a reason behind, and nothing is created that a clerk
cannot see in the register.
"""

from __future__ import annotations

import hashlib
import importlib
import logging
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path

from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import transaction
from django.utils import timezone

from apps.documents.models import Document
from apps.documents.services.upload import save_uploaded_document
from apps.documents.taxonomy import (
    CANONICAL_DOCUMENT_TYPES,
    DOCUMENT_TYPE_LABELS,
    TRANSPORT_DOCUMENT_FAMILY,
    canonical_document_type,
)
from apps.inbox.models import (
    InboxAttachment,
    InboxAttachmentProcessingStatus,
    InboxMessage,
    InboxProcessingStatus,
    InboxSource,
    InboxStatus,
)
from apps.inbox.services.classification import classify_path
from apps.inbox.services.matching import (
    Signals,
    best_match,
    confidence_is_high,
    create_draft_shipment,
    normalise,
    shipments_for_workspace,
    signals_for_attachment,
)
from apps.shipments.models import Shipment

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class IncomingFile:
    """One PDF as it arrived, before it is a row."""

    filename: str
    content: bytes
    content_type: str = "application/pdf"


@dataclass
class TriageResult:
    """What the inbox did with a message, in the words a clerk should see."""

    status: str
    matched_shipment: Shipment | None = None
    created_shipment: Shipment | None = None
    reason: str = ""
    suggested: tuple[str, ...] = field(default_factory=tuple)


def scan_attachment(content: bytes, filename: str) -> None:
    """Reject anything that is not a readable PDF, before it is stored.

    The built-in check is deliberately only a shape check — the ``%PDF-``
    signature — because the application owns no antivirus contract today.
    Deployments that do can point ``INBOX_ATTACHMENT_SCANNER`` at a callable
    with the same ``(content, filename)`` shape; raising rejects the file.
    A scanner that is configured but broken also rejects: fail closed.
    """
    if not content.startswith(b"%PDF-"):
        raise ValueError("Only PDF attachments are supported.")
    from django.conf import settings

    scanner_path = (getattr(settings, "INBOX_ATTACHMENT_SCANNER", "") or "").strip()
    if not scanner_path:
        return
    module_name, _, attribute = scanner_path.rpartition(".")
    scanner = getattr(importlib.import_module(module_name), attribute)
    scanner(content, filename)


def classify_attachment(attachment: InboxAttachment) -> InboxAttachment:
    """(Re)run classification for one stored attachment, recording the outcome.

    A manual reclassification is a clerk's verified decision and is never
    overwritten here: retries re-read the pages, but they do not re-litigate
    a human's type choice.
    """
    if attachment.reclassified_by_id:
        return attachment
    if attachment.extraction_run_id:
        attachment.processing_status = InboxAttachmentProcessingStatus.ATTACHED
        attachment.processing_error = ""
        attachment.save(update_fields=["processing_status", "processing_error"])
        return attachment
    attachment.processing_status = InboxAttachmentProcessingStatus.CLASSIFYING
    attachment.processing_error = ""
    attachment.save(update_fields=["processing_status", "processing_error"])
    try:
        if not attachment.file:
            raise ValueError("The stored file is missing.")
        verdict = classify_path(attachment.file.path, attachment.filename)
    except (OSError, ValueError) as exc:
        attachment.processing_status = InboxAttachmentProcessingStatus.FAILED
        attachment.processing_error = str(exc)[:500]
        attachment.save(update_fields=["processing_status", "processing_error"])
        logger.warning("Inbox classification failed for attachment %s: %s", attachment.pk, exc)
        return attachment
    attachment.document_type = verdict.document_type
    attachment.classification_confidence = (
        Decimal(str(verdict.confidence)) if verdict.confidence is not None else None
    )
    attachment.processing_status = InboxAttachmentProcessingStatus.CLASSIFIED
    attachment.processing_error = ""
    attachment.save(
        update_fields=[
            "classification_confidence",
            "document_type",
            "processing_error",
            "processing_status",
        ]
    )
    return attachment


def store_attachment(
    message: InboxMessage, incoming: IncomingFile, *, classify: bool = True
) -> InboxAttachment:
    """Persist one PDF and, unless deferred, record its classification verdict."""
    scan_attachment(incoming.content, incoming.filename)
    digest = hashlib.sha256(incoming.content).hexdigest()
    attachment = InboxAttachment(
        inbox_message=message,
        filename=Path(incoming.filename).name or "attachment.pdf",
        file_size=len(incoming.content),
        content_type=incoming.content_type or "application/pdf",
        file_hash=digest,
        processing_status=InboxAttachmentProcessingStatus.PENDING,
    )
    attachment.file.save(attachment.filename, ContentFile(incoming.content), save=False)
    attachment.save()
    if classify:
        classify_attachment(attachment)
    return attachment


def create_message(
    *,
    workspace,
    source: str,
    from_email: str = "",
    subject: str = "",
    message_id: str = "",
    received_at=None,
    raw_headers: dict | None = None,
    files: list[IncomingFile] | None = None,
    classify: bool = True,
) -> InboxMessage | None:
    """Create a message and its attachments.

    Returns None when the same Message-ID already exists in this workspace: an
    IMAP poll that re-reads the mailbox must not duplicate the packet.
    """
    if (
        message_id
        and InboxMessage.objects.filter(workspace=workspace, message_id=message_id).exists()
    ):
        return None
    with transaction.atomic():
        message = InboxMessage.objects.create(
            workspace=workspace,
            source=source,
            message_id=message_id or "",
            from_email=from_email[:255],
            subject=subject[:512],
            received_at=received_at or timezone.now(),
            raw_headers=raw_headers or {},
            status=InboxStatus.UNPROCESSED,
            processing_status=(
                InboxProcessingStatus.PENDING if not classify else InboxProcessingStatus.READY
            ),
        )
        for incoming in files or []:
            store_attachment(message, incoming, classify=classify)
        message.attachment_count = message.attachments.count()
        if classify:
            message.status = (
                InboxStatus.CLASSIFIED if message.attachment_count else InboxStatus.UNPROCESSED
            )
            message.processed_at = timezone.now()
            message.save(update_fields=["attachment_count", "processed_at", "status"])
        else:
            # Deferred handling owns classification and triage; the message
            # stays visibly unprocessed until the worker finishes.
            message.save(update_fields=["attachment_count"])
    return message


def message_signals(message: InboxMessage) -> Signals:
    """Merge the identifiers from every attachment on the message.

    First non-empty value wins, field by field, so a bill of lading with no
    invoice number is completed by the commercial invoice beside it.
    """
    merged: dict[str, object] = {
        "bill_or_awb": "",
        "containers": (),
        "invoice_numbers": (),
        "importer_name": "",
        "supplier_name": "",
        "port_of_loading": "",
        "port_of_discharge": "",
        "ata_date": "",
        "eta_date": "",
    }
    for attachment in message.attachments.all():
        signals = signals_for_attachment(attachment)
        for name in (
            "bill_or_awb",
            "importer_name",
            "supplier_name",
            "port_of_loading",
            "port_of_discharge",
        ):
            if not merged[name] and getattr(signals, name):
                merged[name] = getattr(signals, name)
        for name in ("containers", "invoice_numbers"):
            if not merged[name] and getattr(signals, name):
                merged[name] = getattr(signals, name)
        if not merged["ata_date"] and signals.ata_date:
            merged["ata_date"] = signals.ata_date
        if not merged["eta_date"] and signals.eta_date:
            merged["eta_date"] = signals.eta_date
    return Signals(**merged)  # type: ignore[arg-type]


def suggest_for_message(message: InboxMessage):
    """The best existing shipment for this message, or None."""
    return best_match(message_signals(message), shipments_for_workspace(message.workspace))


def candidate_matches_for_message(message: InboxMessage, *, limit: int = 5):
    """Ranked candidate shipments with their supporting/conflicting evidence."""
    from apps.inbox.services.matching import suggest_shipments

    if message.status == InboxStatus.DISMISSED:
        return []
    ranked = suggest_shipments(message_signals(message), shipments_for_workspace(message.workspace))
    return ranked[:limit]


def extracted_metadata_for_message(message: InboxMessage) -> dict:
    """Identifiers read from the packet, each with its source attachment.

    Page-level coordinates are not available at this stage — the signals are
    read from page text without bounding boxes — so the source is the
    attachment a value came from, and nothing pretends to a highlight the
    preview cannot draw. Once an attachment is filed, its extraction run
    carries page/snippet evidence the preview can navigate by.
    """
    sources: dict[str, int | None] = {}

    def remember(name: str, value: object, attachment_id: int | None) -> None:
        if value and name not in sources:
            sources[name] = attachment_id

    for attachment in message.attachments.all():
        signals = signals_for_attachment(attachment)
        remember("bill_or_awb_number", signals.bill_or_awb, attachment.pk)
        remember("importer_name", signals.importer_name, attachment.pk)
        remember("supplier_name", signals.supplier_name, attachment.pk)
        remember("port_of_loading", signals.port_of_loading, attachment.pk)
        remember("port_of_discharge", signals.port_of_discharge, attachment.pk)
        remember("ata_date", signals.ata_date, attachment.pk)
        remember("eta_date", signals.eta_date, attachment.pk)
        for container in signals.containers:
            remember(f"container:{container}", container, attachment.pk)
        for invoice in signals.invoice_numbers:
            remember(f"invoice:{invoice}", invoice, attachment.pk)

    signals = message_signals(message)
    return {
        "importer_name": signals.importer_name,
        "supplier_name": signals.supplier_name,
        "bill_or_awb_number": signals.bill_or_awb,
        "container_numbers": list(signals.containers),
        "invoice_numbers": list(signals.invoice_numbers),
        "port_of_loading": signals.port_of_loading,
        "port_of_discharge": signals.port_of_discharge,
        "eta_date": signals.eta_date,
        "ata_date": signals.ata_date,
        "sources": sources,
    }


def attachments_for(message: InboxMessage, attachment_ids: list[int] | None = None):
    """The attachments named, or all of them, scoped to the message."""
    queryset = message.attachments.all()
    if attachment_ids:
        queryset = queryset.filter(pk__in=attachment_ids)
    return list(queryset)


def attach_to_shipment(
    message: InboxMessage,
    shipment: Shipment,
    attachment_ids: list[int] | None = None,
    *,
    uploaded_by=None,
) -> list[Document]:
    """File this message's documents against a shipment and close the message.

    Filing is idempotent per attachment: one already filed against this
    shipment is returned as-is rather than stored a second time, and one
    filed against a different shipment refuses instead of silently forking
    the packet across two files. A retried request (double click, webhook
    retry, worker replay) therefore converges on the same documents.
    """
    attachments = attachments_for(message, attachment_ids)
    if not attachments:
        raise ValueError("This message has no attachments to attach.")

    documents: list[Document] = []
    pending: list[InboxAttachment] = []
    with transaction.atomic():
        for attachment in attachments:
            if attachment.extraction_run_id:
                filed = attachment.extraction_run.document
                if filed.shipment_id != shipment.pk:
                    raise ValueError(
                        f"{attachment.filename} is already filed against "
                        f"{filed.shipment.reference}."
                    )
                documents.append(filed)
            else:
                pending.append(attachment)

        missing = [a.filename for a in pending if not a.document_type]
        if missing:
            raise ValueError("Classify these documents first: " + ", ".join(sorted(missing)))

        for attachment in pending:
            uploaded = SimpleUploadedFile(
                attachment.filename,
                attachment.file.read(),
                content_type=attachment.content_type or "application/pdf",
            )
            document = save_uploaded_document(
                shipment,
                canonical_document_type(attachment.document_type),
                uploaded,
                uploaded_by=uploaded_by,
            )
            run = document.extraction_runs.order_by("-created_at").first()
            attachment.extraction_run = run
            attachment.processing_status = InboxAttachmentProcessingStatus.ATTACHED
            attachment.processing_error = ""
            attachment.save(
                update_fields=["extraction_run", "processing_error", "processing_status"]
            )
            documents.append(document)
        message.matched_shipment = shipment
        message.status = InboxStatus.MATCHED
        message.processing_status = InboxProcessingStatus.READY
        message.processing_error = ""
        message.processed_at = timezone.now()
        message.save(
            update_fields=[
                "matched_shipment",
                "processed_at",
                "processing_error",
                "processing_status",
                "status",
            ]
        )
    return documents


def create_shipment_from_message(
    message: InboxMessage,
    attachment_ids: list[int] | None = None,
    *,
    created_by=None,
    reference: str = "",
    importer_name: str = "",
    bill_or_awb_number: str = "",
    port_of_loading: str = "",
    port_of_discharge: str = "",
    ata_date=None,
) -> Shipment:
    """Open a shipment from the documents a clerk selected.

    Idempotent: a message already filed against a shipment returns that
    shipment instead of opening a second draft for the same packet. Clerk
    corrections win over inferred values field by field; blank corrections
    keep the extracted value rather than erasing it.
    """
    if message.matched_shipment_id and message.status == InboxStatus.MATCHED:
        return message.matched_shipment
    if reference and Shipment.objects.filter(reference=reference).exists():
        raise ValueError(f"A shipment with reference {reference} already exists.")
    signals = message_signals(message)
    with transaction.atomic():
        shipment = create_draft_shipment(
            workspace=message.workspace,
            created_by=created_by,
            signals=signals,
        )
        changed: list[str] = []
        if reference:
            shipment.reference = reference
            changed.append("reference")
        if importer_name:
            shipment.importer_name = importer_name
            changed.append("importer_name")
        if bill_or_awb_number:
            shipment.bill_or_awb_number = bill_or_awb_number
            changed.append("bill_or_awb_number")
        if port_of_loading:
            shipment.port_of_loading = port_of_loading.upper()
            changed.append("port_of_loading")
        if port_of_discharge:
            shipment.port_of_discharge = port_of_discharge.upper()
            changed.append("port_of_discharge")
        if ata_date is not None:
            shipment.ata_date = ata_date
            changed.append("ata_date")
        shipment.created_from_inbox = True
        changed.append("created_from_inbox")
        shipment.save(update_fields=changed)
        attach_to_shipment(message, shipment, attachment_ids, uploaded_by=created_by)
    return shipment


def triage_message(message: InboxMessage, *, auto_create: bool = True) -> TriageResult:
    """Match, attach, or draft — the decision both ingest paths share."""
    if message.status == InboxStatus.DISMISSED:
        return TriageResult(status=message.status, reason="Message was dismissed.")
    if message.status == InboxStatus.MATCHED and message.matched_shipment_id:
        return TriageResult(
            status=message.status,
            matched_shipment=message.matched_shipment,
            reason="Message is already filed.",
        )

    signals = message_signals(message)
    candidate = best_match(signals, shipments_for_workspace(message.workspace))
    if candidate is not None:
        message.status = InboxStatus.CLASSIFIED
        message.save(update_fields=["status"])
        return TriageResult(
            status=message.status,
            reason=candidate.label,
            suggested=(candidate.reason,),
        )

    if not auto_create:
        return TriageResult(status=message.status, reason="No shipment carries these identifiers.")

    confident = [
        attachment
        for attachment in message.attachments.all()
        if confidence_is_high(attachment.classification_confidence)
    ]
    if not confident:
        return TriageResult(
            status=message.status,
            reason="No confident classification, so this waits for a clerk.",
        )
    if not signals.importer_name:
        return TriageResult(
            status=message.status,
            reason="No importer named on these pages, so no draft was opened.",
        )

    # Draft creation and filing commit together: a retry after a failure
    # halfway through must not leave an empty orphan draft behind.
    with transaction.atomic():
        shipment = create_draft_shipment(
            workspace=message.workspace,
            created_by=message.workspace.created_by if message.workspace else None,
            signals=signals,
        )
        attach_to_shipment(message, shipment, [a.pk for a in confident])
    return TriageResult(
        status=InboxStatus.MATCHED,
        matched_shipment=shipment,
        created_shipment=shipment,
        reason=(
            "No shipment carried these identifiers, so "
            f"{shipment.reference} was opened as a draft."
        ),
    )


def process_inbox_message(message: InboxMessage) -> TriageResult:
    """Classify (where needed) and triage one message; the worker's unit of work.

    Safe to retry: classification skips manual decisions and filed
    attachments, triage is a no-op once filed, and filing itself is
    idempotent per attachment. Partial failures are recorded on the message
    while the attachments that did process still move forward.
    """
    if message.status == InboxStatus.DISMISSED:
        message.processing_status = InboxProcessingStatus.READY
        message.processed_at = timezone.now()
        message.save(update_fields=["processed_at", "processing_status"])
        return TriageResult(status=message.status, reason="Message was dismissed.")
    if message.status == InboxStatus.MATCHED and message.matched_shipment_id:
        message.processing_status = InboxProcessingStatus.READY
        message.processing_error = ""
        message.processed_at = timezone.now()
        message.save(update_fields=["processed_at", "processing_error", "processing_status"])
        return TriageResult(
            status=message.status,
            matched_shipment=message.matched_shipment,
            reason="Message is already filed.",
        )

    message.processing_status = InboxProcessingStatus.PROCESSING
    message.processing_error = ""
    message.save(update_fields=["processing_error", "processing_status"])
    try:
        failures: list[str] = []
        for attachment in message.attachments.all():
            classify_attachment(attachment)
            if attachment.processing_status == InboxAttachmentProcessingStatus.FAILED:
                failures.append(attachment.filename)
        message.refresh_from_db()
        if message.attachments.exists() and message.status == InboxStatus.UNPROCESSED:
            message.status = InboxStatus.CLASSIFIED
            message.save(update_fields=["status"])
        result = triage_message(message)
    except Exception as exc:  # worker boundary: record, do not lose the message
        logger.exception("Inbox processing failed for message %s", message.pk)
        message.processing_status = InboxProcessingStatus.FAILED
        message.processing_error = str(exc)[:500]
        message.processed_at = timezone.now()
        message.save(update_fields=["processed_at", "processing_error", "processing_status"])
        raise

    message.refresh_from_db()
    if failures:
        message.processing_error = ("Could not process: " + ", ".join(sorted(failures)))[:500]
    message.processing_status = (
        InboxProcessingStatus.FAILED
        if failures
        and message.attachments.filter(
            processing_status__in=(
                InboxAttachmentProcessingStatus.CLASSIFIED,
                InboxAttachmentProcessingStatus.ATTACHED,
            )
        ).count()
        == 0
        else InboxProcessingStatus.READY
    )
    message.processed_at = timezone.now()
    message.save(update_fields=["processed_at", "processing_error", "processing_status", "status"])
    return result


def _packet_slots(present: set[str]) -> tuple[int, int, list[str]]:
    """(slots present, slot count, missing labels) for a packet's types.

    The bill of lading and the airway bill are one slot, not two: a packet
    carries one or the other, never both, so completeness must not demand
    both. Every other canonical type is its own slot.
    """
    slots_present = 0
    slot_count = 0
    missing: list[str] = []
    transport_seen = False
    for document_type in CANONICAL_DOCUMENT_TYPES:
        if document_type in TRANSPORT_DOCUMENT_FAMILY:
            if transport_seen:
                continue
            transport_seen = True
            slot_count += 1
            if present & TRANSPORT_DOCUMENT_FAMILY:
                slots_present += 1
            else:
                missing.append("Bill of lading / airway bill")
            continue
        slot_count += 1
        if document_type in present:
            slots_present += 1
        else:
            missing.append(DOCUMENT_TYPE_LABELS[document_type])
    return slots_present, slot_count, missing


def shipment_groups_for_workspace(workspace, *, limit: int = 100) -> list[dict]:
    """Waiting packets grouped by the shipment they look like they belong to.

    The grouping key is the strongest evidence available, in order: the
    shipment a clerk already filed the packet against, the top suggested
    shipment, the B/L or AWB number read off the pages, then the importer.
    A packet with none of those is its own one-message group. Grouping
    confidence is the weakest top-candidate confidence in the group — the
    number a clerk would want before trusting the whole pile — and packet
    completeness unions the types already filed on the shipment with the
    types waiting in the inbox.
    """
    if workspace is None:
        return []
    messages = (
        InboxMessage.objects.filter(
            workspace=workspace,
            status__in=(InboxStatus.UNPROCESSED, InboxStatus.CLASSIFIED),
        )
        .select_related("matched_shipment")
        .prefetch_related("attachments")
        .order_by("-received_at", "-pk")[:limit]
    )
    groups: dict[str, dict] = {}
    for message in messages:
        candidates = candidate_matches_for_message(message, limit=1)
        top = candidates[0] if candidates else None
        metadata = extracted_metadata_for_message(message)
        shipment = message.matched_shipment or (top.shipment if top else None)
        if shipment is not None:
            key = f"shipment:{shipment.pk}"
            reference = shipment.reference
            importer_name = shipment.importer_name
        elif metadata["bill_or_awb_number"]:
            key = f"bill:{normalise(metadata['bill_or_awb_number'])}"
            reference = metadata["bill_or_awb_number"]
            importer_name = metadata["importer_name"]
        elif metadata["importer_name"]:
            key = f"importer:{normalise(metadata['importer_name'])}"
            reference = "Unassigned packet"
            importer_name = metadata["importer_name"]
        else:
            key = f"message:{message.pk}"
            reference = message.subject or "Unassigned packet"
            importer_name = ""
        group = groups.setdefault(
            key,
            {
                "key": key,
                "shipment": shipment,
                "reference": reference,
                "importer_name": importer_name,
                "messages": [],
                "document_types": set(),
                "confidences": [],
                "latest_received_at": message.received_at,
            },
        )
        if group["shipment"] is None and shipment is not None:
            group["shipment"] = shipment
            group["reference"] = reference
            group["importer_name"] = importer_name
        group["messages"].append(
            {
                "id": message.pk,
                "subject": message.subject,
                "from_email": message.from_email,
                "received_at": message.received_at,
                "status": message.status,
                "attachment_count": message.attachment_count,
            }
        )
        group["document_types"].update(
            attachment.document_type
            for attachment in message.attachments.all()
            if attachment.document_type
        )
        if top is not None:
            group["confidences"].append(float(top.confidence))

    payload: list[dict] = []
    for group in groups.values():
        shipment = group["shipment"]
        present = set(group["document_types"])
        if shipment is not None:
            present.update(shipment.documents.values_list("document_type", flat=True))
        slots_present, slot_count, missing = _packet_slots(present)
        payload.append(
            {
                "key": group["key"],
                "shipment_id": shipment.pk if shipment is not None else None,
                "reference": group["reference"],
                "importer_name": group["importer_name"],
                "grouping_confidence": (
                    min(group["confidences"]) if group["confidences"] else None
                ),
                "completeness_percent": (
                    round(100 * slots_present / slot_count) if slot_count else 0
                ),
                "document_slots_present": slots_present,
                "document_slot_count": slot_count,
                "document_types_present": [
                    document_type
                    for document_type in CANONICAL_DOCUMENT_TYPES
                    if document_type in present
                ],
                "missing_document_labels": missing,
                "message_count": len(group["messages"]),
                "document_count": sum(message["attachment_count"] for message in group["messages"]),
                "latest_received_at": group["latest_received_at"],
                "messages": group["messages"],
            }
        )
    return payload


def activity_for_workspace(workspace, *, limit: int = 30) -> list[dict]:
    """The inbox's recent evidence trail, newest first.

    Derived from timestamps the pipeline already persists — receipt,
    processing completion, filing, reclassification and draft creation —
    so the feed is the audit screen's raw material without inventing an
    event the database never recorded.
    """
    if workspace is None:
        return []
    events: list[dict] = []

    def add(kind, occurred_at, title, detail, message=None, attachment=None, shipment=None):
        events.append(
            {
                "kind": kind,
                "occurred_at": occurred_at,
                "title": title,
                "detail": detail,
                "message_id": message.pk if message is not None else None,
                "attachment_id": attachment.pk if attachment is not None else None,
                "shipment_id": shipment.pk if shipment is not None else None,
                "shipment_reference": shipment.reference if shipment is not None else "",
            }
        )

    messages = (
        InboxMessage.objects.filter(workspace=workspace)
        .select_related("matched_shipment")
        .prefetch_related("attachments")
        .order_by("-received_at", "-pk")[:100]
    )
    for message in messages:
        packet = message.subject or message.from_email or "Untitled packet"
        add(
            "received",
            message.received_at,
            "Document received",
            f"{packet} · {message.attachment_count} document(s) via {message.source}",
            message=message,
        )
        failed_attachment = any(
            attachment.processing_status == InboxAttachmentProcessingStatus.FAILED
            for attachment in message.attachments.all()
        )
        if (
            message.processing_status == InboxProcessingStatus.FAILED or failed_attachment
        ) and message.processed_at:
            add(
                "processing_failed",
                message.processed_at,
                "Processing failure",
                message.processing_error or f"{packet} could not be fully read.",
                message=message,
            )
        elif message.status == InboxStatus.MATCHED and message.matched_shipment_id:
            if message.processed_at:
                add(
                    "matched",
                    message.processed_at,
                    "Shipment matched",
                    f"{packet} filed against {message.matched_shipment.reference}.",
                    message=message,
                    shipment=message.matched_shipment,
                )
        elif message.status == InboxStatus.CLASSIFIED and message.processed_at:
            add(
                "classified",
                message.processed_at,
                "Document classified",
                f"{packet} classified and waiting for a decision.",
                message=message,
            )

    reclassified = (
        InboxAttachment.objects.filter(
            inbox_message__workspace=workspace,
            reclassified_at__isnull=False,
        )
        .select_related("inbox_message", "reclassified_by")
        .order_by("-reclassified_at", "-pk")[:100]
    )
    for attachment in reclassified:
        label = DOCUMENT_TYPE_LABELS.get(attachment.document_type, attachment.document_type)
        detail = f"{attachment.filename} reclassified as {label}"
        if attachment.reclassified_by_id:
            detail += f" by {attachment.reclassified_by.get_username()}"
        add(
            "manual_correction",
            attachment.reclassified_at,
            "Manual correction",
            detail,
            message=attachment.inbox_message,
            attachment=attachment,
        )

    drafts = Shipment.objects.filter(workspace=workspace, created_from_inbox=True).order_by(
        "-created_at", "-pk"
    )[:100]
    for shipment in drafts:
        add(
            "shipment_created",
            shipment.created_at,
            "Shipment created",
            f"{shipment.reference} opened from the inbox for {shipment.importer_name}.",
            shipment=shipment,
        )

    events.sort(key=lambda event: event["occurred_at"], reverse=True)
    return events[:limit]


def workspace_forward_address(workspace) -> str:
    """The forwarding address for a workspace, creating its settings row once."""
    from apps.accounts.models import InboxSettings

    settings_row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
    return settings_row.forward_address


__all__ = [
    "IncomingFile",
    "TriageResult",
    "attach_to_shipment",
    "candidate_matches_for_message",
    "classify_attachment",
    "create_message",
    "create_shipment_from_message",
    "extracted_metadata_for_message",
    "message_signals",
    "process_inbox_message",
    "scan_attachment",
    "store_attachment",
    "suggest_for_message",
    "triage_message",
    "workspace_forward_address",
]

# Kept importable for the management command's typing without pulling Django
# models into callers that only need the enum.
SOURCE_IMAP = InboxSource.IMAP
SOURCE_FORWARD = InboxSource.FORWARD
