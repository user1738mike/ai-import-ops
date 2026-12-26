"""HTTP serializers for shipment and check-run resources."""

from rest_framework import serializers

from apps.accounts.models import ImporterClient
from apps.accounts.services import active_workspace_for_request
from apps.compliance.rules.registry import current_version
from apps.documents.schemas import normalize_incoterm
from apps.shipments.models import CheckRun, Shipment


class ShipmentSerializer(serializers.ModelSerializer):
    """Create and return shipment records."""

    documents = serializers.SerializerMethodField()
    latest_check = serializers.SerializerMethodField()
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
            "created_at",
            "documents",
            "latest_check",
        )
        read_only_fields = ("id", "workspace", "clearance_stage", "created_at")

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

    def get_latest_check(self, obj: Shipment) -> dict | None:
        check_run = obj.check_runs.first()
        if check_run is None:
            return None
        return CheckRunSerializer(check_run).data


class CheckRunSerializer(serializers.ModelSerializer):
    """Return the complete persisted check result without reshaping its JSON."""

    class Meta:
        model = CheckRun
        fields = ("id", "rules_version", "passed", "result", "created_at")
        read_only_fields = fields


class CheckRunRequestSerializer(serializers.Serializer):
    """Validate a requested shipment check and optional rule-set version."""

    shipment = serializers.PrimaryKeyRelatedField(queryset=Shipment.objects.all())
    rules_version = serializers.CharField(required=False, default=current_version)
