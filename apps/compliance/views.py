"""Tenant-scoped compliance status, checklist, and discrepancy endpoints."""

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.compliance.serializers import (
    ComplianceStatusSerializer,
    DiscrepancyResolutionSerializer,
    DiscrepancyResolveInputSerializer,
)
from apps.compliance.services.resolution import (
    NotResolvable,
    ResolutionError,
    UnknownFinding,
    resolve_discrepancy,
)
from apps.compliance.services.status import discrepancy_payload, shipment_status_payload
from apps.shipments.access import shipments_for_request
from apps.shipments.models import CheckRun, Shipment
from apps.shipments.serializers import CheckRunSerializer
from apps.shipments.services.orchestration import run_check_for_shipment


def _latest_check_run(shipment: Shipment) -> CheckRun | None:
    return CheckRun.objects.filter(shipment=shipment).order_by("-checked_at", "-pk").first()


class ShipmentComplianceView(APIView):
    """Read current checklist/readiness or refresh it from reviewed field values."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(responses={status.HTTP_200_OK: ComplianceStatusSerializer})
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        return Response(
            ComplianceStatusSerializer(
                shipment_status_payload(shipment, _latest_check_run(shipment))
            ).data
        )

    @extend_schema(
        request=None,
        responses={status.HTTP_201_CREATED: ComplianceStatusSerializer},
    )
    def post(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        check_run = run_check_for_shipment(shipment)
        return Response(
            ComplianceStatusSerializer(shipment_status_payload(shipment, check_run)).data,
            status=status.HTTP_201_CREATED,
        )


class ShipmentDiscrepancyListView(APIView):
    """List every finding of the latest check with its key and resolution state."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict})
    def get(self, request, shipment_id: int):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        check_run = _latest_check_run(shipment)
        discrepancies = discrepancy_payload(shipment, check_run)
        return Response(
            {
                "shipment_id": shipment.pk,
                "check_run_id": check_run.pk if check_run else None,
                "discrepancies": discrepancies,
                "unresolved_count": sum(1 for item in discrepancies if item["unresolved"]),
            }
        )


class ShipmentDiscrepancyResolveView(APIView):
    """Append an audited resolution for one finding and refresh the check."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=DiscrepancyResolveInputSerializer,
        responses={status.HTTP_201_CREATED: DiscrepancyResolutionSerializer},
    )
    def post(self, request, shipment_id: int, finding_key: str):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        input_serializer = DiscrepancyResolveInputSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        payload = input_serializer.validated_data

        try:
            resolution, check_run = resolve_discrepancy(
                shipment,
                finding_key,
                action=payload["resolution_action"],
                reason=payload["reason"],
                actor=request.user,
            )
        except UnknownFinding as exc:
            raise NotFound(str(exc)) from exc
        except NotResolvable as exc:
            raise ValidationError({"finding_key": str(exc)}) from exc
        except ResolutionError as exc:
            raise ValidationError({"resolution_action": str(exc)}) from exc

        return Response(
            {
                "resolution": DiscrepancyResolutionSerializer(resolution).data,
                "check_run": CheckRunSerializer(check_run).data,
                "status": ComplianceStatusSerializer(
                    shipment_status_payload(shipment, check_run)
                ).data,
            },
            status=status.HTTP_201_CREATED,
        )
