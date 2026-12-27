"""Billing usage endpoint."""

from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import active_workspace_for_request
from apps.billing.services import usage_payload
from apps.shipments.access import shipments_for_request


class BillingUsageView(APIView):
    """Plan, current-cycle usage, and the per-shipment billing register."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Billing"])
    def get(self, request):
        shipments = (
            shipments_for_request(request)
            .prefetch_related("documents__extraction_runs", "check_runs", "discrepancy_resolutions")
            .select_related("importer_client")
        )
        return Response(
            usage_payload(
                workspace=active_workspace_for_request(request),
                shipments=shipments,
            )
        )
