"""Shipment and compliance-run HTTP endpoints."""

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import mixins, status, viewsets
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.shipments.access import shipments_for_request
from apps.shipments.models import CheckRun, Shipment
from apps.shipments.serializers import (
    CheckRunRequestSerializer,
    CheckRunSerializer,
    ShipmentSerializer,
)
from apps.shipments.services.orchestration import run_check_for_shipment


@extend_schema_view(
    list=extend_schema(tags=["Shipments"]),
    create=extend_schema(tags=["Shipments"]),
    retrieve=extend_schema(tags=["Shipments"]),
)
class ShipmentViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Create and retrieve shipments without mutating audit-linked records."""

    queryset = Shipment.objects.prefetch_related(
        "documents__extraction_runs",
        "check_runs__documents",
    )
    serializer_class = ShipmentSerializer
    permission_classes = (IsAuthenticated,)

    def get_queryset(self):
        return shipments_for_request(self.request).prefetch_related(
            "documents__extraction_runs",
            "check_runs__documents",
        )

    def perform_create(self, serializer):
        from apps.accounts.services import active_workspace_for_request

        workspace = active_workspace_for_request(self.request)
        serializer.save(created_by=self.request.user, workspace=workspace)


@extend_schema_view(
    list=extend_schema(tags=["Check runs"]),
    retrieve=extend_schema(tags=["Check runs"]),
)
class CheckRunViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Run and retrieve immutable compliance-check snapshots."""

    queryset = CheckRun.objects.select_related("shipment").prefetch_related("documents")
    serializer_class = CheckRunSerializer
    permission_classes = (IsAuthenticated,)

    def get_queryset(self):
        return super().get_queryset().filter(
            shipment__in=shipments_for_request(self.request),
        )

    @extend_schema(
        request=CheckRunRequestSerializer,
        responses={status.HTTP_201_CREATED: CheckRunSerializer},
        tags=["Check runs"],
    )
    def create(self, request, *args, **kwargs):
        request_serializer = CheckRunRequestSerializer(data=request.data)
        request_serializer.fields["shipment"].queryset = shipments_for_request(request)
        request_serializer.is_valid(raise_exception=True)
        data = request_serializer.validated_data
        try:
            check_run = run_check_for_shipment(
                shipment=data["shipment"],
                rules_version=data["rules_version"],
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(
            self.get_serializer(check_run).data,
            status=status.HTTP_201_CREATED,
        )


class CheckRunView(APIView):
    """Run a shipment check or retrieve its latest persisted result."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        responses={status.HTTP_200_OK: CheckRunSerializer},
        tags=["Shipment checks"],
    )
    def get(self, request, shipment_id: int):
        shipment = get_object_or_404(
            shipments_for_request(request),
            pk=shipment_id,
        )
        check_run = get_object_or_404(
            shipment.check_runs.order_by("-checked_at", "-pk")
        )
        return Response(CheckRunSerializer(check_run).data)

    @extend_schema(
        request=None,
        responses={status.HTTP_201_CREATED: CheckRunSerializer},
        tags=["Shipment checks"],
    )
    def post(self, request, shipment_id: int):
        shipment = get_object_or_404(
            shipments_for_request(request),
            pk=shipment_id,
        )
        check_run = run_check_for_shipment(shipment)
        return Response(
            CheckRunSerializer(check_run).data,
            status=status.HTTP_201_CREATED,
        )
