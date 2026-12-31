"""HTTP serializers for shipment and check-run resources."""

from decimal import Decimal

from rest_framework import serializers

from apps.accounts.models import ImporterClient
from apps.accounts.services import active_workspace_for_request
from apps.compliance.rules.registry import current_version
from apps.documents.models import EXTRACTABLE_DOCUMENT_TYPE_CHOICES
from apps.documents.schemas import normalize_incoterm
from apps.shipments.models import (
    CheckRun,
    ClearanceStage,
    Shipment,
    ShipmentTransportMode,
)
from apps.shipments.services.triage import triage_shipment

MAX_INGEST_FILES = 12
MAX_UPLOAD_BYTES = 25 * 1024 * 1024


class ShipmentSerializer(serializers.ModelSerializer):
    """Create and return shipment records."""

    documents = serializers.SerializerMethodField()
    # Bounded: the audit trail shows recent removals, not the whole history.
    document_deletions = serializers.SerializerMethodField()
    # The live portal link, so the header knows whether to offer "Share",
    # "Copy link", or "Revoke link" without a second round trip.
    client_link = serializers.SerializerMethodField()
    latest_check = serializers.SerializerMethodField()
    audit_status = serializers.SerializerMethodField()
    free_days = serializers.SerializerMethodField()
    importer_client = serializers.PrimaryKeyRelatedField(
        queryset=ImporterClient.objects.none(),
        required=False,
        allow_null=True,
    )
    port_of_loading = serializers.RegexField(
        regex=r"^[A-Z]{2}[A-Z0-9]{3}$",
        required=False,
        allow_blank=True,
    )
    port_of_discharge = serializers.RegexField(
        regex=r"^[A-Z]{2}[A-Z0-9]{3}$",
        required=False,
        allow_blank=True,
    )

    class Meta:
        model = Shipment
        fields = (
            "id",
            "reference",
            "importer_name",
            "workspace",
            "importer_client",
            "bill_or_awb_number",
            "transport_mode",
            "incoterm",
            "port_of_loading",
            "port_of_discharge",
            "ata_date",
            "free_days_allowed",
            "daily_demurrage_rate",
            "clearance_stage",
            "created_from_inbox",
            "created_at",
            "documents",
            "document_deletions",
            "client_link",
            "latest_check",
            "audit_status",
            "free_days",
        )
        read_only_fields = (
            "id",
            "workspace",
            "clearance_stage",
            "created_from_inbox",
            "created_at",
        )

    def get_fields(self):
        fields = super().get_fields()
        request = self.context.get("request")
        workspace = (
            active_workspace_for_request(request)
            if request is not None and request.user.is_authenticated
            else None
        )
        if workspace is not None:
            fields["importer_client"].queryset = ImporterClient.objects.filter(
                workspace=workspace,
                is_active=True,
            )
        return fields

    def validate_incoterm(self, value: str) -> str:
        if not value:
            return value
        try:
            return normalize_incoterm(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def get_documents(self, obj: Shipment) -> list[dict]:
        from apps.documents.serializers import DocumentSerializer

        return DocumentSerializer(
            obj.documents.all(),
            many=True,
            context=self.context,
        ).data

    def get_client_link(self, obj: Shipment) -> dict | None:
        """The active portal link, or None when nothing is being shared."""
        from apps.portal.serializers import ClientPortalLinkSerializer

        for link in obj.client_links.all():
            if link.is_active:
                return ClientPortalLinkSerializer(link).data
        return None

    def get_document_deletions(self, obj: Shipment) -> list[dict]:
        """The removal record for documents this shipment no longer has."""
        from apps.documents.serializers import DocumentDeletionSerializer

        return DocumentDeletionSerializer(
            obj.document_deletions.all()[:20],
            many=True,
        ).data

    def get_latest_check(self, obj: Shipment) -> dict | None:
        check_run = obj.check_runs.filter(stale=False).first()
        if check_run is None:
            return None
        return CheckRunSerializer(check_run).data

    def _triage(self, obj: Shipment):
        """Reuse the triage the list view already computed for this row."""
        return getattr(obj, "triage", None) or triage_shipment(obj)

    def get_audit_status(self, obj: Shipment) -> dict:
        triage = self._triage(obj)
        return {
            "has_check": triage.has_check,
            "mismatch_count": triage.mismatch_count,
            "unresolved_mismatch_count": triage.unresolved_mismatch_count,
            "unresolved_count": triage.unresolved_count,
            "missing_document_types": triage.missing_document_types,
            "unextractable_document_types": triage.unextractable_document_types,
            "ready_to_lodge": triage.ready_to_lodge,
        }

    def get_free_days(self, obj: Shipment) -> dict:
        free = self._triage(obj).free_days
        return {
            "ata_date": free.ata_date,
            "free_days_allowed": free.free_days_allowed,
            "free_days_remaining": free.free_days_remaining,
            "days_overdue": free.days_overdue,
            "status": free.status,
        }


class CheckRunSerializer(serializers.ModelSerializer):
    """Return the complete persisted check result without reshaping its JSON."""

    class Meta:
        model = CheckRun
        fields = ("id", "rules_version", "passed", "stale", "result", "created_at")
        read_only_fields = fields


class CheckRunRequestSerializer(serializers.Serializer):
    """Validate a requested shipment check and optional rule-set version."""

    shipment = serializers.PrimaryKeyRelatedField(queryset=Shipment.objects.all())
    rules_version = serializers.CharField(required=False, default=current_version)


class ShipmentIngestSerializer(serializers.Serializer):
    """Shipment metadata plus a queued packet of labelled documents."""

    importer_name = serializers.CharField(max_length=255, trim_whitespace=True)
    importer_client = serializers.PrimaryKeyRelatedField(
        queryset=ImporterClient.objects.none(),
        required=False,
        allow_null=True,
    )
    reference = serializers.CharField(
        max_length=64,
        required=False,
        allow_blank=True,
    )
    bill_or_awb_number = serializers.CharField(
        max_length=128,
        required=False,
        allow_blank=True,
    )
    transport_mode = serializers.ChoiceField(
        choices=ShipmentTransportMode.choices,
        required=False,
        allow_blank=True,
    )
    incoterm = serializers.CharField(max_length=3, required=False, allow_blank=True)
    port_of_loading = serializers.RegexField(
        regex=r"^[A-Z]{2}[A-Z0-9]{3}$",
        required=False,
        allow_blank=True,
    )
    port_of_discharge = serializers.RegexField(
        regex=r"^[A-Z]{2}[A-Z0-9]{3}$",
        required=False,
        allow_blank=True,
    )
    ata_date = serializers.DateField(required=False, allow_null=True)
    free_days_allowed = serializers.IntegerField(
        required=False,
        allow_null=True,
        min_value=0,
        max_value=60,
    )
    document_types = serializers.ListField(
        child=serializers.ChoiceField(choices=EXTRACTABLE_DOCUMENT_TYPE_CHOICES),
        allow_empty=False,
    )
    files = serializers.ListField(child=serializers.FileField(), allow_empty=False)

    def get_fields(self):
        fields = super().get_fields()
        request = self.context.get("request")
        workspace = (
            active_workspace_for_request(request)
            if request is not None and request.user.is_authenticated
            else None
        )
        if workspace is not None:
            fields["importer_client"].queryset = ImporterClient.objects.filter(
                workspace=workspace,
                is_active=True,
            )
        return fields

    def validate_incoterm(self, value: str) -> str:
        if not value:
            return value
        try:
            return normalize_incoterm(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def validate(self, attrs):
        if len(attrs["files"]) != len(attrs["document_types"]):
            raise serializers.ValidationError(
                {"document_types": "Choose one document type for every queued file."}
            )
        if len(attrs["files"]) > MAX_INGEST_FILES:
            raise serializers.ValidationError(
                {"files": f"Upload at most {MAX_INGEST_FILES} documents at a time."}
            )
        duplicates = len(attrs["document_types"]) - len(set(attrs["document_types"]))
        if duplicates:
            raise serializers.ValidationError(
                {
                    "document_types": (
                        "Each canonical document type may appear once per packet; "
                        "upload the replacement separately."
                    )
                }
            )
        for uploaded_file in attrs["files"]:
            if not str(uploaded_file.name or "").lower().endswith(".pdf"):
                raise serializers.ValidationError(
                    {"files": "Only PDF intake is supported until OCR lands."}
                )
        return attrs


class StageAdvanceInputSerializer(serializers.Serializer):
    """Advance one stage, or name the exact stage to move to."""

    target_stage = serializers.ChoiceField(
        choices=ClearanceStage.choices,
        required=False,
        allow_blank=True,
    )
    note = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")


class DemurrageSettingsInputSerializer(serializers.Serializer):
    """ATA, free-day allowance, and the optional explicit daily demurrage rate."""

    ata_date = serializers.DateField(required=False, allow_null=True)
    free_days_allowed = serializers.IntegerField(
        required=False,
        allow_null=True,
        min_value=0,
        max_value=60,
    )
    daily_demurrage_rate = serializers.DecimalField(
        max_digits=18,
        decimal_places=2,
        required=False,
        allow_null=True,
        min_value=Decimal("0"),
    )


class QueueRecommendationSerializer(serializers.Serializer):
    """The action the queue would take, and the confidence behind it."""

    kind = serializers.CharField()
    document = serializers.CharField()
    reason = serializers.CharField()
    # A ratio on the wire is a string for the same reason money is: no float.
    confidence = serializers.CharField()


class ExceptionRowSerializer(serializers.Serializer):
    """One unresolved exception, exactly as the queue service built it."""

    exception_key = serializers.CharField()
    exception_type = serializers.CharField()
    exception_label = serializers.CharField()
    detail = serializers.CharField()
    shipment_id = serializers.IntegerField()
    shipment_ref = serializers.CharField()
    importer = serializers.CharField()
    customer_tier = serializers.CharField(allow_null=True, allow_blank=True)
    field_name = serializers.CharField(allow_null=True, allow_blank=True)
    documents = serializers.ListField(child=serializers.CharField())
    values = serializers.DictField(child=serializers.CharField())
    resolvable = serializers.BooleanField()
    money_at_risk = serializers.DecimalField(max_digits=18, decimal_places=2, allow_null=True)
    money_at_risk_currency = serializers.CharField(allow_null=True, allow_blank=True)
    money_at_risk_unpriced = serializers.BooleanField()
    duty_at_risk = serializers.DecimalField(max_digits=18, decimal_places=2, allow_null=True)
    demurrage_at_risk = serializers.DecimalField(max_digits=18, decimal_places=2, allow_null=True)
    free_days_remaining = serializers.IntegerField(allow_null=True)
    days_overdue = serializers.IntegerField()
    blocked = serializers.BooleanField()
    recommended_action = QueueRecommendationSerializer(allow_null=True)
    recommendation_confidence = serializers.DecimalField(
        max_digits=6, decimal_places=4, allow_null=True
    )


class QueueBulkAcceptSerializer(serializers.Serializer):
    """The keys a clerk selected, bounded so one request cannot do unbounded work."""

    exception_keys = serializers.ListField(
        child=serializers.CharField(max_length=64),
        allow_empty=False,
        max_length=200,
    )
