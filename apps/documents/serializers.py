"""HTTP serializers for document uploads and extraction audit records."""

from decimal import Decimal, InvalidOperation

from rest_framework import serializers

from apps.documents.models import (
    EXTRACTABLE_DOCUMENT_TYPE_CHOICES,
    Document,
    DocumentDeletion,
    DocumentFieldVerification,
    ExtractionRun,
    SupplierLayout,
)
from apps.shipments.models import Shipment


class SupplierLayoutSerializer(serializers.ModelSerializer):
    """One learned supplier layout, as the settings screen lists it."""

    document_type_label = serializers.CharField(
        source="get_document_type_display",
        read_only=True,
    )

    class Meta:
        model = SupplierLayout
        fields = (
            "id",
            "supplier_name",
            "document_type",
            "document_type_label",
            "sample_count",
            "confidence",
            "last_seen_at",
            "created_at",
            "updated_at",
        )
        read_only_fields = fields


class SupplierLayoutRefSerializer(serializers.ModelSerializer):
    """The layout a run used, trimmed to what the Verify badge needs."""

    class Meta:
        model = SupplierLayout
        fields = ("id", "supplier_name", "document_type", "sample_count")
        read_only_fields = fields


def _field_confidence(field: object) -> Decimal | None:
    if not isinstance(field, dict):
        return None
    try:
        return Decimal(str(field.get("confidence")))
    except (InvalidOperation, TypeError, ValueError):
        return None


class ExtractionRunSerializer(serializers.ModelSerializer):
    """Expose persisted extracted values together with their provenance."""

    supplier_layout = serializers.SerializerMethodField()
    needs_review = serializers.SerializerMethodField()

    class Meta:
        model = ExtractionRun
        fields = (
            "id",
            "extractor_used",
            "fields",
            "errors",
            "created_at",
            "supplier_layout",
            "layout_similarity",
            "needs_review",
        )
        read_only_fields = fields

    def get_supplier_layout(self, obj: ExtractionRun) -> dict | None:
        if obj.supplier_layout_id is None:
            return None
        return SupplierLayoutRefSerializer(obj.supplier_layout).data

    def get_needs_review(self, obj: ExtractionRun) -> bool:
        """True when any extracted value sits below the review confidence floor.

        This is the "classifier is unsure" signal behind the Verify page's
        "Mark as new supplier layout" action: the same 0.9 floor the
        extraction contract flags for human review.
        """
        for field in (obj.fields or {}).values():
            if not isinstance(field, dict):
                continue
            value = field.get("value")
            if value is None or (isinstance(value, str) and not value.strip()):
                continue
            confidence = _field_confidence(field)
            if confidence is not None and confidence < Decimal("0.9"):
                return True
        return False


class DocumentFieldVerificationSerializer(serializers.ModelSerializer):
    actor_username = serializers.CharField(
        source="actor.get_username",
        read_only=True,
        allow_null=True,
    )
    reviewed_by = serializers.IntegerField(source="actor_id", read_only=True, allow_null=True)
    reviewed_by_username = serializers.CharField(
        source="actor.get_username",
        read_only=True,
        allow_null=True,
    )
    reviewed_at = serializers.DateTimeField(source="created_at", read_only=True)

    class Meta:
        model = DocumentFieldVerification
        fields = (
            "id",
            "field_name",
            "status",
            "unit",
            "extracted_value",
            "verified_value",
            "source_page_number",
            "source_snippet",
            "bounding_box",
            "confidence_score",
            "actor",
            "actor_username",
            "reviewed_by",
            "reviewed_by_username",
            "reason",
            "created_at",
            "reviewed_at",
        )
        read_only_fields = fields


class DocumentSerializer(serializers.ModelSerializer):
    """Expose uploaded document identity and its latest extraction snapshot."""

    latest_extraction = serializers.SerializerMethodField()
    verification_status = serializers.SerializerMethodField()
    field_verifications = serializers.SerializerMethodField()

    class Meta:
        model = Document
        fields = (
            "id",
            "shipment",
            "document_type",
            "original_filename",
            "file_hash",
            "uploaded_by",
            "uploaded_at",
            "latest_extraction",
            "verification_status",
            "field_verifications",
        )
        read_only_fields = fields

    def get_latest_extraction(self, obj: Document) -> dict | None:
        extraction = obj.extraction_runs.first()
        if extraction is None:
            return None
        return ExtractionRunSerializer(extraction).data

    def get_verification_status(self, obj: Document) -> dict[str, str]:
        extraction = obj.extraction_runs.first()
        statuses = (
            {name: "unconfirmed" for name in extraction.fields} if extraction is not None else {}
        )
        for verification in obj.field_verifications.all().order_by("created_at", "pk"):
            statuses[verification.field_name] = verification.status
        return statuses

    def get_field_verifications(self, obj: Document) -> list[dict]:
        # Chronological (oldest first) so the last event per field is the
        # newest review; the frontend relies on this order as a fallback.
        verifications = obj.field_verifications.select_related("actor").order_by(
            "created_at", "pk"
        )
        return DocumentFieldVerificationSerializer(verifications, many=True).data


class FieldReviewInputSerializer(serializers.Serializer):
    """Validate a reviewer-entered value and its audit note."""

    verified_value = serializers.JSONField()
    reason = serializers.CharField(trim_whitespace=True, allow_blank=False, max_length=2000)
    unit = serializers.CharField(required=False, allow_blank=True, max_length=16)
    source_page_number = serializers.IntegerField(required=False, min_value=1)
    source_snippet = serializers.CharField(required=False, allow_blank=True, max_length=4000)

    def validate_verified_value(self, value):
        if value is None or isinstance(value, dict | list | bool):
            raise serializers.ValidationError("Enter a non-empty text or numeric field value.")
        if isinstance(value, str) and not value.strip():
            raise serializers.ValidationError("This field may not be blank.")
        return value


class ManualFieldEntrySerializer(serializers.Serializer):
    """Validate a reviewer-entered value for a scanned or unextractable document."""

    field_name = serializers.CharField(trim_whitespace=True, max_length=128)
    verified_value = serializers.JSONField()
    unit = serializers.CharField(required=False, allow_blank=True, max_length=16)
    reason = serializers.CharField(trim_whitespace=True, allow_blank=False, max_length=2000)
    source_page_number = serializers.IntegerField(required=False, min_value=1)
    source_snippet = serializers.CharField(required=False, allow_blank=True, max_length=4000)

    def validate_verified_value(self, value):
        if value is None or isinstance(value, dict | list | bool):
            raise serializers.ValidationError("Enter a non-empty text or numeric field value.")
        if isinstance(value, str) and not value.strip():
            raise serializers.ValidationError("This field may not be blank.")
        return value

    def validate_unit(self, value: str) -> str:
        return value.strip().upper()


class DocumentUploadSerializer(serializers.Serializer):
    """Validate shipment when standalone, document type, and uploaded PDF inputs."""

    shipment = serializers.PrimaryKeyRelatedField(
        queryset=Shipment.objects.all(),
        required=False,
    )
    document_type = serializers.ChoiceField(choices=EXTRACTABLE_DOCUMENT_TYPE_CHOICES)
    file = serializers.FileField()

    def validate_file(self, uploaded_file):
        if uploaded_file.size < 1:
            raise serializers.ValidationError("The PDF file is empty.")
        if not uploaded_file.name.lower().endswith(".pdf"):
            raise serializers.ValidationError("PDF only files are accepted.")
        return uploaded_file


class DocumentDeletionSerializer(serializers.ModelSerializer):
    """What the caller gets back after removing a source file.

    The row is gone, so this is the only description of it that still exists —
    the client uses it for the toast and the audit trail uses it for the record.
    """

    document_type_label = serializers.CharField(
        source="get_document_type_display",
        read_only=True,
    )
    uploaded_by_username = serializers.CharField(
        source="uploaded_by.get_username",
        read_only=True,
        allow_null=True,
    )
    deleted_by_username = serializers.CharField(
        source="deleted_by.get_username",
        read_only=True,
        allow_null=True,
    )

    class Meta:
        model = DocumentDeletion
        fields = (
            "document_id",
            "document_type",
            "document_type_label",
            "original_filename",
            "file_hash",
            "uploaded_by_username",
            "uploaded_at",
            "deleted_by_username",
            "deleted_at",
        )
        read_only_fields = fields
