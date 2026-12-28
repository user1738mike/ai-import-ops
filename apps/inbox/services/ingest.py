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
from apps.documents.taxonomy import canonical_document_type
from apps.inbox.models import InboxAttachment, InboxMessage, InboxSource, InboxStatus
from apps.inbox.services.classification import classify_path
from apps.inbox.services.matching import (
    Signals,
    best_match,
    confidence_is_high,
    create_draft_shipment,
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


def store_attachment(message: InboxMessage, incoming: IncomingFile) -> InboxAttachment:
    """Persist one PDF and record its classification verdict."""
    digest = hashlib.sha256(incoming.content).hexdigest()
    attachment = InboxAttachment(
        inbox_message=message,
        filename=Path(incoming.filename).name or "attachment.pdf",
        file_size=len(incoming.content),
        content_type=incoming.content_type or "application/pdf",
        file_hash=digest,
    )
    attachment.file.save(attachment.filename, ContentFile(incoming.content), save=False)
    verdict = classify_path(attachment.file.path, attachment.filename)
    attachment.document_type = verdict.document_type
    attachment.classification_confidence = (
        Decimal(str(verdict.confidence)) if verdict.confidence is not None else None
    )
    attachment.save()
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
        )
        for incoming in files or []:
            store_attachment(message, incoming)
        message.attachment_count = message.attachments.count()
        message.status = (
            InboxStatus.CLASSIFIED if message.attachment_count else InboxStatus.UNPROCESSED
        )
        message.save(update_fields=["attachment_count", "status"])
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
        "port_of_loading": "",
        "port_of_discharge": "",
        "ata_date": "",
    }
    for attachment in message.attachments.all():
        signals = signals_for_attachment(attachment)
        for name in ("bill_or_awb", "importer_name", "port_of_loading", "port_of_discharge"):
            if not merged[name] and getattr(signals, name):
                merged[name] = getattr(signals, name)
        for name in ("containers", "invoice_numbers"):
            if not merged[name] and getattr(signals, name):
                merged[name] = getattr(signals, name)
        if not merged["ata_date"] and signals.ata_date:
            merged["ata_date"] = signals.ata_date
    return Signals(**merged)  # type: ignore[arg-type]


def suggest_for_message(message: InboxMessage):
    """The best existing shipment for this message, or None."""
    return best_match(message_signals(message), shipments_for_workspace(message.workspace))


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
    """File this message's documents against a shipment and close the message."""
    attachments = attachments_for(message, attachment_ids)
    if not attachments:
        raise ValueError("This message has no attachments to attach.")
    missing = [a.filename for a in attachments if not a.document_type]
    if missing:
        raise ValueError("Classify these documents first: " + ", ".join(sorted(missing)))
    documents: list[Document] = []
    with transaction.atomic():
        for attachment in attachments:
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
            attachment.save(update_fields=["extraction_run"])
            documents.append(document)
        message.matched_shipment = shipment
        message.status = InboxStatus.MATCHED
        message.save(update_fields=["matched_shipment", "status"])
    return documents


def create_shipment_from_message(
    message: InboxMessage,
    attachment_ids: list[int] | None = None,
    *,
    created_by=None,
    reference: str = "",
    importer_name: str = "",
) -> Shipment:
    """Open a shipment from the documents a clerk selected."""
    signals = message_signals(message)
    with transaction.atomic():
        shipment = create_draft_shipment(
            workspace=message.workspace,
            created_by=created_by,
            signals=signals,
        )
        if reference:
            shipment.reference = reference
        if importer_name:
            shipment.importer_name = importer_name
        shipment.created_from_inbox = True
        shipment.save(update_fields=["reference", "importer_name", "created_from_inbox"])
        attach_to_shipment(message, shipment, attachment_ids, uploaded_by=created_by)
    return shipment


def triage_message(message: InboxMessage, *, auto_create: bool = True) -> TriageResult:
    """Match, attach, or draft — the decision both ingest paths share."""
    if message.status == InboxStatus.DISMISSED:
        return TriageResult(status=message.status, reason="Message was dismissed.")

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


def workspace_forward_address(workspace) -> str:
    """The forwarding address for a workspace, creating its settings row once."""
    from apps.accounts.models import InboxSettings

    settings_row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
    return settings_row.forward_address


__all__ = [
    "IncomingFile",
    "TriageResult",
    "attach_to_shipment",
    "create_message",
    "create_shipment_from_message",
    "message_signals",
    "store_attachment",
    "suggest_for_message",
    "triage_message",
    "workspace_forward_address",
]

# Kept importable for the management command's typing without pulling Django
# models into callers that only need the enum.
SOURCE_IMAP = InboxSource.IMAP
SOURCE_FORWARD = InboxSource.FORWARD
