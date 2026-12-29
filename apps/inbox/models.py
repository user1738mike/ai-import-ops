"""Mailbox ingest: messages arriving by IMAP or forwarding address.

A message is the envelope; each PDF it carries is an ``InboxAttachment`` that is
classified against the nine canonical document types and either matched to an
existing shipment or turned into a draft. Nothing here writes a shipment
directly: the matching service owns that decision, and it flags every shipment
it creates with ``created_from_inbox`` so the register can ask for a review.
"""

from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.documents.models import DOCUMENT_TYPE_CHOICES


class InboxSource(models.TextChoices):
    IMAP = "imap", "IMAP mailbox"
    FORWARD = "forward", "Forwarding address"


class InboxStatus(models.TextChoices):
    UNPROCESSED = "unprocessed", "Unprocessed"
    CLASSIFIED = "classified", "Classified"
    MATCHED = "matched", "Matched"
    DISMISSED = "dismissed", "Dismissed"


class InboxProcessingStatus(models.TextChoices):
    """Where background handling has got to, separately from the clerk's queue.

    ``status`` says whether a human still owes the message a decision;
    ``processing_status`` says whether the machine has finished reading it.
    Keeping the two apart means a message can be fully classified and still
    be waiting for a clerk (`ready` + `classified`), or unread and unfiled
    (`pending` + `unprocessed`) without either fact hiding the other.
    """

    PENDING = "pending", "Pending"
    PROCESSING = "processing", "Processing"
    READY = "ready", "Ready"
    FAILED = "failed", "Failed"


class InboxAttachmentProcessingStatus(models.TextChoices):
    PENDING = "pending", "Pending"
    CLASSIFYING = "classifying", "Classifying"
    CLASSIFIED = "classified", "Classified"
    ATTACHED = "attached", "Attached"
    FAILED = "failed", "Failed"


class InboxMessage(models.Model):
    """One email that arrived with trade documents attached."""

    workspace = models.ForeignKey(
        "accounts.Workspace",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="inbox_messages",
    )
    source = models.CharField(max_length=16, choices=InboxSource.choices)
    # RFC 5322 Message-ID when the source has one. IMAP polls the same mailbox
    # repeatedly, so this is the only thing that stops a re-read creating a
    # second copy of the same email.
    message_id = models.CharField(max_length=255, blank=True, default="")
    from_email = models.CharField(max_length=255, blank=True, default="")
    subject = models.CharField(max_length=512, blank=True, default="")
    received_at = models.DateTimeField(default=timezone.now)
    raw_headers = models.JSONField(default=dict, blank=True)
    attachment_count = models.PositiveIntegerField(default=0)
    status = models.CharField(
        max_length=16,
        choices=InboxStatus.choices,
        default=InboxStatus.UNPROCESSED,
    )
    matched_shipment = models.ForeignKey(
        "shipments.Shipment",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="inbox_messages",
    )
    # Background handling is reported separately from the clerk-facing
    # ``status`` above, and failures keep their reason instead of vanishing
    # into a log line nobody on the queue screen can see.
    processing_status = models.CharField(
        max_length=16,
        choices=InboxProcessingStatus.choices,
        default=InboxProcessingStatus.PENDING,
    )
    processing_error = models.TextField(blank=True, default="")
    processed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-received_at", "-pk")
        constraints = [
            models.UniqueConstraint(
                fields=("workspace", "message_id"),
                condition=models.Q(message_id__gt=""),
                name="unique_inbox_message_id_per_workspace",
            ),
        ]
        indexes = [
            models.Index(fields=("workspace", "status", "-received_at")),
        ]

    def __str__(self) -> str:
        return f"{self.subject or self.from_email or 'message'} ({self.source})"

    def recount_attachments(self) -> int:
        self.attachment_count = self.attachments.count()
        self.save(update_fields=["attachment_count"])
        return self.attachment_count


class InboxAttachment(models.Model):
    """One PDF carried by a message, with its classification verdict."""

    inbox_message = models.ForeignKey(
        InboxMessage,
        on_delete=models.CASCADE,
        related_name="attachments",
    )
    file = models.FileField(upload_to="inbox/%Y/%m/")
    filename = models.CharField(max_length=255)
    file_size = models.PositiveIntegerField(default=0)
    content_type = models.CharField(max_length=128, blank=True, default="")
    file_hash = models.CharField(max_length=64, db_index=True)
    # Blank is a legitimate state: an unattempted classification must read as
    # "not classified" rather than being forced into one of the nine types.
    document_type = models.CharField(
        max_length=32,
        choices=DOCUMENT_TYPE_CHOICES,
        blank=True,
        default="",
    )
    classification_confidence = models.DecimalField(
        max_digits=4,
        decimal_places=3,
        null=True,
        blank=True,
    )
    extraction_run = models.ForeignKey(
        "documents.ExtractionRun",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="inbox_attachments",
    )
    processing_status = models.CharField(
        max_length=16,
        choices=InboxAttachmentProcessingStatus.choices,
        default=InboxAttachmentProcessingStatus.PENDING,
    )
    processing_error = models.TextField(blank=True, default="")
    # A manual reclassification is a verified decision, not another guess:
    # who made it and when are part of the record, and a later classifier
    # pass must not silently overwrite it.
    reclassified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="inbox_reclassifications",
    )
    reclassified_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("created_at", "pk")
        indexes = [
            models.Index(fields=("inbox_message", "-created_at")),
        ]

    def __str__(self) -> str:
        return self.filename

    @property
    def confidence(self) -> float | None:
        """The score as a float, or None when the attachment was never scored."""
        if self.classification_confidence is None:
            return None
        return float(self.classification_confidence)
