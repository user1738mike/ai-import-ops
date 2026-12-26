"""Uploaded trade documents and immutable extraction snapshots."""

from django.conf import settings
from django.db import models


class DocumentType(models.TextChoices):
    """Canonical document types accepted by the extraction pipeline."""

    COMMERCIAL_INVOICE = "commercial_invoice", "Commercial invoice"
    PACKING_LIST = "packing_list", "Packing list"
    BILL_OF_LADING = "bill_of_lading", "Bill of lading"
    AIRWAY_BILL = "airway_bill", "Airway bill"
    CERTIFICATE_OF_ORIGIN = "certificate_of_origin", "Certificate of origin"
    INSURANCE_CERTIFICATE = "insurance_certificate", "Insurance certificate"
    IDF_PERMIT = "idf_permit", "IDF / permit"
    EXPORT_DECLARATION = "export_declaration", "Export declaration"
    DRAFT_BL = "draft_bl", "Draft bill of lading"
    FREIGHT_INVOICE = "freight_invoice", "Freight invoice"


class VerificationStatus(models.TextChoices):
    UNCONFIRMED = "unconfirmed", "Unconfirmed"
    CONFIRMED = "confirmed", "Confirmed"
    OVERRIDDEN = "overridden", "Overridden"


DOCUMENT_TYPE_CHOICES = DocumentType.choices
EXTRACTABLE_DOCUMENT_TYPE_CHOICES = tuple(
    choice
    for choice in DOCUMENT_TYPE_CHOICES
    if choice[0]
    in {
        DocumentType.COMMERCIAL_INVOICE,
        DocumentType.EXPORT_DECLARATION,
        DocumentType.DRAFT_BL,
        DocumentType.FREIGHT_INVOICE,
    }
)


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
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at", "-pk")

    def __str__(self) -> str:
        return f"{self.document} ({self.extractor_used})"
