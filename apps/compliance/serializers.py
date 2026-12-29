"""JSON representation of shipment compliance readiness."""

from rest_framework import serializers

from apps.compliance.models import DiscrepancyResolution, PatternFlag, ResolutionAction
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
    """Validate a resolution action and the audit reason it may require.

    Two ways to say the same thing: the historical ``resolution_action`` and the
    clerk-facing ``accept`` (``doc_a`` / ``doc_b`` / ``recommended``), which the
    copilot screen uses because it does not know which document is "source A".
    """

    ACCEPT_CHOICES = {
        "doc_a": ResolutionAction.ACCEPT_SOURCE_A,
        "doc_b": ResolutionAction.ACCEPT_SOURCE_B,
        "recommended": ResolutionAction.ACCEPT_RECOMMENDED,
    }

    resolution_action = serializers.ChoiceField(choices=ResolutionAction.choices, required=False)
    accept = serializers.ChoiceField(choices=sorted(ACCEPT_CHOICES), required=False)
    reason = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
        trim_whitespace=True,
        max_length=2000,
    )

    def validate(self, attrs):
        action = attrs.get("resolution_action")
        accept = attrs.get("accept")
        if bool(action) == bool(accept):
            raise serializers.ValidationError(
                {
                    "accept": (
                        "Send exactly one of `resolution_action` or `accept` "
                        "(doc_a, doc_b, recommended)."
                    )
                }
            )
        if accept:
            attrs["resolution_action"] = self.ACCEPT_CHOICES[accept]
        if attrs["resolution_action"] == ResolutionAction.OVERRIDE and not attrs["reason"].strip():
            raise serializers.ValidationError(
                {"reason": "Overriding a discrepancy requires an audit reason."}
            )
        return attrs


class PatternFlagInputSerializer(serializers.Serializer):
    """What a clerk says is right, when they disagree with the copilot."""

    correct_document_type = serializers.CharField(max_length=32)
    note = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
        trim_whitespace=True,
        max_length=2000,
    )


class PatternFlagSerializer(serializers.ModelSerializer):
    """The recorded disagreement, as the audit knows it."""

    flagged_by_username = serializers.CharField(
        source="flagged_by.get_username",
        read_only=True,
        allow_null=True,
    )

    class Meta:
        model = PatternFlag
        fields = (
            "id",
            "shipment",
            "finding_key",
            "field_name",
            "documents",
            "correct_document_type",
            "recommended_document_type",
            "agreed",
            "note",
            "pattern_entry",
            "flagged_by",
            "flagged_by_username",
            "flagged_at",
        )
        read_only_fields = fields
