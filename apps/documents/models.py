"""Uploaded trade documents and immutable extraction snapshots."""

from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES, DOCUMENT_TYPE_LABELS


class DocumentType(models.TextChoices):
    """Canonical document types accepted by the extraction pipeline."""

    COMMERCIAL_INVOICE = "commercial_invoice", DOCUMENT_TYPE_LABELS["commercial_invoice"]
    PACKING_LIST = "packing_list", DOCUMENT_TYPE_LABELS["packing_list"]
    BILL_OF_LADING = "bill_of_lading", DOCUMENT_TYPE_LABELS["bill_of_lading"]
    AIRWAY_BILL = "airway_bill", DOCUMENT_TYPE_LABELS["airway_bill"]
    EXPORT_DECLARATION = "export_declaration", DOCUMENT_TYPE_LABELS["export_declaration"]
    CERTIFICATE_OF_ORIGIN = "certificate_of_origin", DOCUMENT_TYPE_LABELS["certificate_of_origin"]
    INSURANCE_CERTIFICATE = (
        "insurance_certificate",
        DOCUMENT_TYPE_LABELS["insurance_certificate"],
    )
    IDF_PERMIT = "idf_permit", DOCUMENT_TYPE_LABELS["idf_permit"]
    FREIGHT_INVOICE = "freight_invoice", DOCUMENT_TYPE_LABELS["freight_invoice"]


class VerificationStatus(models.TextChoices):
    UNCONFIRMED = "unconfirmed", "Unconfirmed"
    CONFIRMED = "confirmed", "Confirmed"
    OVERRIDDEN = "overridden", "Overridden"
    MANUAL = "manual", "Manual entry"


DOCUMENT_TYPE_CHOICES = DocumentType.choices

# Every canonical document type is uploadable and extractable. The taxonomy
# module is the source of truth; this assertion fails loudly if the two drift.
assert (
    tuple(value for value, _label in DOCUMENT_TYPE_CHOICES) == CANONICAL_DOCUMENT_TYPES
), "DocumentType choices must match the canonical document taxonomy"

EXTRACTABLE_DOCUMENT_TYPE_CHOICES = DOCUMENT_TYPE_CHOICES


class Document(models.Model):
    """A PDF uploaded for one shipment, retained as an audit source."""

    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="documents",
    )
    document_type = models.CharField(max_length=32, choices=DOCUMENT_TYPE_CHOICES)
    file = models.FileField(upload_to="documents/%Y/%m/")
    original_filename = models.CharField(max_length=255)
    file_hash = models.CharField(max_length=64)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="uploaded_trade_documents",
    )
    uploaded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("document_type", "-uploaded_at", "-pk")
        indexes = [
            models.Index(fields=("shipment", "document_type", "-uploaded_at")),
        ]

    def __str__(self) -> str:
        return f"{self.document_type}: {self.original_filename}"


class DocumentFieldVerification(models.Model):
    """Append-only review event for one extracted field and its source evidence."""

    document = models.ForeignKey(
        Document,
        on_delete=models.CASCADE,
        related_name="field_verifications",
    )
    field_name = models.CharField(max_length=128)
    # The unit a reviewer asserted for a weight (or the currency of an amount).
    # Weights are compared in kilograms, so the unit travels with the value
    # instead of being guessed from the document.
    unit = models.CharField(max_length=16, blank=True, default="")
    status = models.CharField(
        max_length=16,
        choices=VerificationStatus.choices,
        default=VerificationStatus.UNCONFIRMED,
    )
    extracted_value = models.JSONField(null=True, blank=True)
    verified_value = models.JSONField(null=True, blank=True)
    source_page_number = models.PositiveIntegerField(null=True, blank=True)
    source_snippet = models.TextField(blank=True)
    bounding_box = models.JSONField(null=True, blank=True)
    confidence_score = models.DecimalField(
        max_digits=6,
        decimal_places=5,
        null=True,
        blank=True,
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="document_field_verifications",
    )
    reason = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("created_at", "pk")
        indexes = [
            models.Index(fields=("document", "field_name", "-created_at")),
        ]

    def __str__(self) -> str:
        return f"{self.document_id}:{self.field_name} ({self.status})"


class SupplierLayout(models.Model):
    """One supplier's document structure, learned from its own shipments.

    The fingerprint holds heading anchors (see
    ``apps.documents.extractors.layout``), never extracted values, so two
    invoices from the same supplier share a layout even though every amount
    and reference differs. Rows accumulate samples from the first document
    seen; below ``MIN_LEARNED_SAMPLES`` a row records learning without
    steering extraction, and at five it starts being offered to the LLM
    extractor as a layout-specific prompt. ``confidence`` is the mean anchor
    similarity of the samples counted against the stored prototype.
    """

    workspace = models.ForeignKey(
        "accounts.Workspace",
        on_delete=models.CASCADE,
        related_name="supplier_layouts",
    )
    supplier_name = models.CharField(max_length=255)
    # Normalised identity (see extractors.layout.supplier_key); the display
    # name above keeps the first-seen casing.
    supplier_key = models.CharField(max_length=255)
    document_type = models.CharField(max_length=32, choices=DOCUMENT_TYPE_CHOICES)
    layout_fingerprint = models.JSONField(default=dict)
    fingerprint_hash = models.CharField(max_length=64)
    sample_count = models.PositiveIntegerField(default=0)
    confidence = models.DecimalField(max_digits=5, decimal_places=4, default=0)
    last_seen_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("supplier_name", "document_type", "-last_seen_at", "-pk")
        constraints = [
            models.UniqueConstraint(
                fields=("workspace", "document_type", "supplier_key", "fingerprint_hash"),
                name="unique_supplier_layout_per_fingerprint",
            )
        ]
        indexes = [
            models.Index(fields=("workspace", "document_type", "supplier_key")),
            models.Index(fields=("workspace", "document_type", "-sample_count")),
        ]

    def __str__(self) -> str:
        return f"{self.supplier_name} {self.document_type} ({self.sample_count})"


class ExtractionRun(models.Model):
    """The exact field values and provenance returned for a document."""

    document = models.ForeignKey(
        Document,
        on_delete=models.CASCADE,
        related_name="extraction_runs",
    )
    extractor_used = models.CharField(
        max_length=16,
        choices=(
            ("llm", "LLM"),
            ("fallback", "Fallback"),
            ("manual", "Manual"),
            ("none", "None"),
        ),
    )
    fields = models.JSONField(default=dict)
    errors = models.JSONField(default=list)
    # The learned layout this extraction used, when one had been earned.
    # Null similarity with a layout set means a clerk stamped the run by
    # marking the document as a new layout, rather than the matcher did.
    supplier_layout = models.ForeignKey(
        SupplierLayout,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="extraction_runs",
    )
    layout_similarity = models.DecimalField(
        max_digits=5,
        decimal_places=4,
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at", "-pk")

    def __str__(self) -> str:
        return f"{self.document} ({self.extractor_used})"


class DocumentDeletion(models.Model):
    """An append-only record of a source file a clerk removed from a shipment.

    Deleting a document is meant to be destructive: the row, its stored file and
    everything extracted from it go, because a file a clerk does not want filed
    must not keep feeding the checklist. What may not go is the answer to "where
    did that invoice go?" — the shipment file has to survive a confused reviewer,
    an auditor's question and a second look.

    So this record keeps the *identity* of the removed file (type, filename,
    hash, who uploaded it and when) and who removed it, without holding a
    reference to the row that no longer exists.
    """

    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="document_deletions",
    )
    document_id = models.PositiveIntegerField()
    document_type = models.CharField(max_length=32, choices=DOCUMENT_TYPE_CHOICES)
    original_filename = models.CharField(max_length=255)
    file_hash = models.CharField(max_length=64)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    uploaded_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="document_deletions",
    )
    deleted_at = models.DateTimeField(default=timezone.now)
    reason = models.TextField(blank=True)

    class Meta:
        ordering = ("-deleted_at", "-pk")
        indexes = [models.Index(fields=("shipment", "-deleted_at"))]

    def __str__(self) -> str:
        return f"{self.shipment_id}: {self.document_type} #{self.document_id} deleted"
