"""JSON representation of shipment compliance readiness."""

from rest_framework import serializers

from apps.shipments.serializers import CheckRunSerializer


class ComplianceStatusSerializer(serializers.Serializer):
    shipment_id = serializers.IntegerField()
    check_run = CheckRunSerializer(allow_null=True)
    missing_document_checklist = serializers.ListField(
        child=serializers.DictField(),
    )
    discrepancies = serializers.ListField(child=serializers.DictField())
    unextractable_documents = serializers.ListField(child=serializers.CharField())
    ready_for_lodgement = serializers.BooleanField()
