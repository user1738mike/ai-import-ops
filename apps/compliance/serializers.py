"""JSON representation of shipment compliance readiness."""

from rest_framework import serializers

from apps.compliance.models import DiscrepancyResolution, ResolutionAction
from apps.shipments.serializers import CheckRunSerializer


class ComplianceStatusSerializer(serializers.Serializer):
    shipment_id = serializers.IntegerField()
    check_run = CheckRunSerializer(allow_null=True)
    missing_document_checklist = serializers.ListField(
        child=serializers.DictField(),
    )
    discrepancies = serializers.ListField(child=serializers.DictField())
    unresolved_discrepancy_count = serializers.IntegerField()
    unextractable_documents = serializers.ListField(child=serializers.CharField())
    ready_for_lodgement = serializers.BooleanField()


class DiscrepancyResolutionSerializer(serializers.ModelSerializer):
    """One reviewer decision on one finding, with who and when."""

    resolved_by_username = serializers.CharField(
        source="resolved_by.get_username",
        read_only=True,
        allow_null=True,
    )
    resolved_at = serializers.DateTimeField(read_only=True)

    class Meta:
        model = DiscrepancyResolution
        fields = (
            "id",
            "shipment",
            "finding_key",
            "finding_code",
            "field_name",
            "documents",
            "resolution_action",
            "accepted_document",
            "reason",
            "resolved_by",
            "resolved_by_username",
            "resolved_at",
        )
        read_only_fields = fields


class DiscrepancyResolveInputSerializer(serializers.Serializer):
    """Validate a resolution action and the audit reason it may require."""

    resolution_action = serializers.ChoiceField(choices=ResolutionAction.choices)
    reason = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
        trim_whitespace=True,
        max_length=2000,
    )

    def validate(self, attrs):
        if attrs["resolution_action"] == ResolutionAction.OVERRIDE and not attrs["reason"].strip():
            raise serializers.ValidationError(
                {"reason": "Overriding a discrepancy requires an audit reason."}
            )
        return attrs
