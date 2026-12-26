"""Tenant-scoped compliance status and check endpoints."""

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.compliance.rules.registry import current_version, get_ruleset
from apps.compliance.serializers import ComplianceStatusSerializer
from apps.documents.models import Document
from apps.documents.taxonomy import resolve_required_documents
from apps.shipments.access import shipments_for_request
from apps.shipments.models import CheckRun, Shipment
from apps.shipments.serializers import CheckRunSerializer
from apps.shipments.services.orchestration import run_check_for_shipment


class ShipmentComplianceView(APIView):
    """Read current checklist/readiness or refresh it from reviewed field values."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(responses={status.HTTP_200_OK: ComplianceStatusSerializer})
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        check_run = (
            CheckRun.objects.filter(shipment=shipment).order_by("-checked_at", "-pk").first()
        )
        return Response(self._status_payload(shipment, check_run))

    @extend_schema(
        request=None,
        responses={status.HTTP_201_CREATED: ComplianceStatusSerializer},
    )
    def post(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        check_run = run_check_for_shipment(shipment)
        return Response(
            self._status_payload(shipment, check_run),
            status=status.HTTP_201_CREATED,
        )

    @staticmethod
    def _status_payload(shipment: Shipment, check_run: CheckRun | None) -> dict:
        ruleset = get_ruleset(check_run.rules_version if check_run else current_version())
        required_types = tuple(
            dict.fromkeys(
                document_type for rule in ruleset.rules for document_type in rule.required_in
            )
        )
        uploaded_types = set(
            Document.objects.filter(shipment=shipment).values_list(
                "document_type",
                flat=True,
            )
        )
        recorded_missing = check_run.result.get("missing_documents", []) if check_run else []
        # A sea shipment carries a bill of lading, an air shipment an airway
        # bill: collapse the transport pair to the one this shipment needs.
        expected_types = resolve_required_documents(
            list(required_types),
            uploaded_types,
            shipment.transport_mode,
        )
        checklist = [
            {
                "document_type": document_type,
                "uploaded": document_type in uploaded_types,
                "missing": document_type not in uploaded_types or document_type in recorded_missing,
            }
            for document_type in expected_types
        ]
        result = check_run.result if check_run else {}
        discrepancies = [
            {
                "field_name": field_result.get("field_name"),
                "failures": [
                    failure
                    for failure in field_result.get("failures", [])
                    if failure.get("code") == "mismatch"
                ],
            }
            for field_result in result.get("field_results", [])
            if any(
                failure.get("code") == "mismatch" for failure in field_result.get("failures", [])
            )
        ]
        unextractable = result.get("unextractable_documents", [])
        missing = any(item["missing"] for item in checklist)
        payload = {
            "shipment_id": shipment.pk,
            "check_run": CheckRunSerializer(check_run).data if check_run else None,
            "missing_document_checklist": checklist,
            "discrepancies": discrepancies,
            "unextractable_documents": unextractable,
            "ready_for_lodgement": bool(
                check_run and check_run.passed and not missing and not unextractable
            ),
        }
        return ComplianceStatusSerializer(payload).data
