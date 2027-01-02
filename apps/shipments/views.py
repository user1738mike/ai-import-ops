"""Shipment and compliance-run HTTP endpoints."""

import json

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.db.models import Count
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.text import slugify
from drf_spectacular.utils import OpenApiParameter, extend_schema, extend_schema_view
from rest_framework import mixins, status, viewsets
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.documents.extractors.errors import ExtractionError
from apps.documents.services.upload import save_uploaded_document
from apps.shipments.access import shipments_for_request
from apps.shipments.filters import PageRequest, ShipmentFilters
from apps.shipments.models import CheckRun, ClearanceStage, Shipment, ShipmentTransportMode
from apps.shipments.serializers import (
    CheckRunRequestSerializer,
    CheckRunSerializer,
    DemurrageSettingsInputSerializer,
    ExceptionRowSerializer,
    QueueBulkAcceptSerializer,
    ShipmentIngestSerializer,
    ShipmentSerializer,
    StageAdvanceInputSerializer,
)
from apps.shipments.services.control_tower import (
    export_csv,
    filtered_rows,
    list_payload,
    triaged_rows,
)
from apps.shipments.services.exception_queue import (
    ACTIVE_STAGES,
    QueueFilters,
    build_exceptions,
    parse_sort,
    sort_rows,
    summarise,
)
from apps.shipments.services.export_pack import (
    ExportBlocked,
    audit_report,
    cost_summary_csv,
    customs_entry_csv,
    export_readiness,
)
from apps.shipments.services.milestones import (
    StageError,
    advance_stage,
    demurrage_payload,
    milestone_payload,
)
from apps.shipments.services.orchestration import run_check_for_shipment
from apps.shipments.services.preflight import latest_preflight, report_payload, run_preflight
from apps.shipments.services.queue_actions import bulk_accept
from apps.shipments.services.references import next_shipment_reference


@extend_schema_view(
    list=extend_schema(tags=["Shipments"]),
    create=extend_schema(tags=["Shipments"]),
    retrieve=extend_schema(tags=["Shipments"]),
    update=extend_schema(tags=["Shipments"]),
    partial_update=extend_schema(tags=["Shipments"]),
)
class ShipmentViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    viewsets.GenericViewSet,
):
    """Create, retrieve, and edit shipment *metadata*.

    PATCH (partial_update) is metadata-only: the serializer's read-only
    fields (id, workspace, clearance_stage, created_from_inbox, created_at)
    keep audit-linked records immutable, while importer, routing, and ATA
    fields stay editable after the shipment exists.
    """

    serializer_class = ShipmentSerializer
    permission_classes = (IsAuthenticated,)

    def get_queryset(self):
        return (
            shipments_for_request(self.request)
            .prefetch_related(
                "documents__extraction_runs",
                "check_runs__documents",
                "discrepancy_resolutions",
                "document_deletions",
                "client_links",
            )
            .select_related("importer_client")
        )

    @extend_schema(
        parameters=[
            OpenApiParameter("status", str, description="Triage bucket"),
            OpenApiParameter("search", str, description="Reference, B/L, invoice, importer"),
            OpenApiParameter("transport_mode", str, description="sea | air | road | rail"),
            OpenApiParameter("port_of_discharge", str, description="UN/LOCODE"),
            OpenApiParameter("clearance_stage", str, description="Clearance stage"),
            OpenApiParameter("page", int, description="1-based page number"),
            OpenApiParameter("page_size", int, description="10 | 25 | 50"),
        ],
        responses={status.HTTP_200_OK: dict},
    )
    def list(self, request, *args, **kwargs):
        filters = ShipmentFilters.parse(request.query_params)
        page_request = PageRequest.parse(request.query_params)
        payload, rows = list_payload(self.get_queryset(), filters, page_request)
        payload["results"] = self.get_serializer(rows, many=True).data
        response = Response(payload)
        # The register changes as clerks file and remove documents; a cached
        # list response would keep a deleted document on screen.
        response["Cache-Control"] = "no-store"
        return response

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
        return (
            super()
            .get_queryset()
            .filter(
                shipment__in=shipments_for_request(self.request),
            )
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
        # A re-audited file has several runs; the newest is the one that speaks
        # for it. Ordering by pk as well keeps two runs from the same instant
        # deterministic instead of raising MultipleObjectsReturned.
        check_run = shipment.check_runs.filter(stale=False).order_by("-checked_at", "-pk").first()
        if check_run is None:
            raise NotFound("No audit has run for this shipment yet.")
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


def queue_shipments(queryset):
    """Everything still in the clearing process, with the queue's relations loaded."""
    return (
        queryset.filter(clearance_stage__in=ACTIVE_STAGES)
        .select_related("importer_client", "landed_cost_valuation")
        .prefetch_related("documents", "check_runs", "discrepancy_resolutions")
    )


class ExceptionQueueView(APIView):
    """One row per unresolved exception, ordered by the money it puts at risk.

    Unpaged on purpose: a clerk works a bounded list, and a page boundary would
    let the header counts describe rows the clerk was never given. Filtering and
    sorting happen server-side because they are part of the contract, and the
    echo of both is returned so a client can prove which view it is showing.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Queue"])
    def get(self, request):
        filters = QueueFilters.parse(request.query_params)
        sort = parse_sort(request.query_params)
        exceptions = build_exceptions(queue_shipments(shipments_for_request(request)))
        rows = sort_rows(filters.apply(exceptions), sort)
        return Response(
            {
                "rows": ExceptionRowSerializer(rows, many=True).data,
                "summary": summarise(rows),
                "sort": sort,
                "filters": {
                    "min_money_at_risk": (
                        format(filters.min_money_at_risk, "f")
                        if filters.min_money_at_risk is not None
                        else None
                    ),
                    "max_free_days": filters.max_free_days,
                    "blocked_only": filters.blocked_only,
                    "customer_tier": filters.customer_tier or None,
                },
                "generated_at": timezone.now(),
            }
        )


class QueueBulkAcceptView(APIView):
    """Apply the recommendation behind each selected exception, per item.

    A key that cannot be accepted is reported with the reason; the ones that
    can are applied independently, so one stale row cannot undo a batch.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=QueueBulkAcceptSerializer,
        responses={status.HTTP_200_OK: dict},
        tags=["Queue"],
    )
    def post(self, request):
        serializer = QueueBulkAcceptSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payload = bulk_accept(
            queue_shipments(shipments_for_request(request)),
            serializer.validated_data["exception_keys"],
            actor=request.user,
        )
        return Response(payload)


class ShipmentSummaryView(APIView):
    """Live triage counts for the sidebar badge and the five filter cards."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipments"])
    def get(self, request):
        filters = ShipmentFilters.parse(request.query_params)
        queryset = filters.apply(
            shipments_for_request(request)
            .prefetch_related(
                "documents__extraction_runs",
                "check_runs__documents",
                "discrepancy_resolutions",
                "document_deletions",
            )
            .select_related("importer_client")
        )
        rows = triaged_rows(queryset)
        from apps.shipments.services.control_tower import summary_payload

        return Response(
            {
                "counts": summary_payload(rows),
                "filters": {
                    "search": filters.search,
                    "transport_mode": filters.transport_mode,
                    "port_of_discharge": filters.port_of_discharge,
                    "clearance_stage": filters.clearance_stage,
                    "importer_client": filters.importer_client,
                },
                "generated_at": timezone.now(),
            }
        )


class ShipmentFacetsView(APIView):
    """Distinct register values that seed the control-tower toolbar selects.

    Only values that actually occur in the caller's workspace are returned, so a
    filter can never offer an option that matches nothing.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipments"])
    def get(self, request):
        queryset = shipments_for_request(request)

        ports = (
            queryset.exclude(port_of_discharge="")
            .values("port_of_discharge")
            .annotate(shipments=Count("id"))
            .order_by("-shipments", "port_of_discharge")
        )
        modes = (
            queryset.exclude(transport_mode="")
            .values("transport_mode")
            .annotate(shipments=Count("id"))
        )
        stages = (
            queryset.values("clearance_stage")
            .annotate(shipments=Count("id"))
            .order_by("clearance_stage")
        )

        def stage_label(value: str) -> str:
            try:
                return ClearanceStage(value).label
            except ValueError:
                return value

        def mode_label(value: str) -> str:
            try:
                return ShipmentTransportMode(value).label
            except ValueError:
                return value

        return Response(
            {
                "ports_of_discharge": [
                    {"code": row["port_of_discharge"], "shipments": row["shipments"]}
                    for row in ports
                ],
                "transport_modes": [
                    {
                        "value": row["transport_mode"],
                        "label": mode_label(row["transport_mode"]),
                        "shipments": row["shipments"],
                    }
                    for row in sorted(modes, key=lambda row: row["transport_mode"])
                ],
                "clearance_stages": [
                    {
                        "value": row["clearance_stage"],
                        "label": stage_label(row["clearance_stage"]),
                        "shipments": row["shipments"],
                    }
                    for row in stages
                ],
                "generated_at": timezone.now(),
            }
        )


class ShipmentExportView(APIView):
    """Download the filtered register as CSV, honouring the active triage bucket."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: bytes}, tags=["Shipments"])
    def get(self, request):
        filters = ShipmentFilters.parse(request.query_params)
        queryset = filters.apply(
            shipments_for_request(request)
            .prefetch_related(
                "documents__extraction_runs",
                "check_runs__documents",
                "discrepancy_resolutions",
                "document_deletions",
            )
            .select_related("importer_client")
        )
        rows = triaged_rows(queryset)
        visible = filtered_rows(rows, filters)
        visible_map = {shipment.pk: triage for shipment, triage in rows}
        body = export_csv([(shipment, visible_map[shipment.pk]) for shipment in visible])
        stamp = timezone.now().strftime("%Y%m%d-%H%M")
        filename = f"shipments-{stamp}.csv"
        response = HttpResponse(body, content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="{slugify(filename)}"'
        return response


class ShipmentIngestView(APIView):
    """Create a shipment from a labelled multi-document packet and audit it."""

    permission_classes = (IsAuthenticated,)
    parser_classes = (MultiPartParser,)

    @extend_schema(
        request=ShipmentIngestSerializer,
        responses={status.HTTP_201_CREATED: ShipmentSerializer},
        tags=["Shipments"],
    )
    def post(self, request):
        # ?defer_check=true files the packet and returns the extracted fields
        # without running the audit yet; the intake review approves first and
        # POST /api/shipments/{id}/check/ runs the check on approval. The
        # default (no flag) keeps the historical create-and-audit behaviour.
        defer_check = (
            str(request.query_params.get("defer_check", "")).lower()
            in ("true", "1", "yes")
            or str(request.data.get("defer_check", "")).lower() in ("true", "1", "yes")
        )
        payload = {
            "importer_name": request.data.get("importer_name", ""),
            "files": request.data.getlist("files"),
            "document_types": request.data.getlist("document_types"),
        }
        for field in (
            "reference",
            "bill_or_awb_number",
            "transport_mode",
            "incoterm",
            "port_of_loading",
            "port_of_discharge",
            "ata_date",
            "free_days_allowed",
        ):
            value = request.data.get(field)
            if value not in (None, ""):
                payload[field] = value
        importer_client = request.data.get("importer_client")
        if importer_client not in (None, ""):
            payload["importer_client"] = importer_client

        serializer = ShipmentIngestSerializer(data=payload, context={"request": request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        from apps.accounts.services import active_workspace_for_request

        reference = data.get("reference") or next_shipment_reference()
        if Shipment.objects.filter(reference=reference).exists():
            raise ValidationError({"reference": "A shipment with this reference already exists."})

        try:
            with transaction.atomic():
                shipment = Shipment.objects.create(
                    reference=reference,
                    importer_name=data["importer_name"],
                    importer_client=data.get("importer_client"),
                    bill_or_awb_number=data.get("bill_or_awb_number", ""),
                    transport_mode=data.get("transport_mode", ""),
                    incoterm=data.get("incoterm", ""),
                    port_of_loading=data.get("port_of_loading", ""),
                    port_of_discharge=data.get("port_of_discharge", ""),
                    ata_date=data.get("ata_date"),
                    free_days_allowed=data.get("free_days_allowed"),
                    created_by=request.user,
                    workspace=active_workspace_for_request(request),
                )
                for document_type, uploaded_file in zip(
                    data["document_types"],
                    data["files"],
                    strict=True,
                ):
                    save_uploaded_document(
                        shipment,
                        document_type,
                        uploaded_file,
                        uploaded_by=request.user,
                    )
                check_run = (
                    None if defer_check else run_check_for_shipment(shipment)
                )
        except ExtractionError as exc:
            raise ValidationError({"files": str(exc)}) from exc

        return Response(
            {
                "shipment": self._shipment_payload(request, shipment),
                "check_run": (
                    CheckRunSerializer(check_run).data if check_run is not None else None
                ),
                "documents_uploaded": len(data["files"]),
            },
            status=status.HTTP_201_CREATED,
        )

    @staticmethod
    def _shipment_payload(request, shipment: Shipment) -> dict:
        refreshed = (
            Shipment.objects.filter(pk=shipment.pk)
            .prefetch_related(
                "documents__extraction_runs",
                "check_runs__documents",
                "discrepancy_resolutions",
                "document_deletions",
            )
            .select_related("importer_client")
            .first()
        )
        return ShipmentSerializer(refreshed, context={"request": request}).data


class ShipmentStageView(APIView):
    """Advance the clearance stage, refusing the move while blockers remain."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipments"])
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        return Response(milestone_payload(shipment))

    @extend_schema(
        request=StageAdvanceInputSerializer,
        responses={status.HTTP_200_OK: dict, status.HTTP_409_CONFLICT: dict},
        tags=["Shipments"],
    )
    def post(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        serializer = StageAdvanceInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target = serializer.validated_data.get("target_stage") or None
        note = serializer.validated_data.get("note", "")
        try:
            outcome = advance_stage(shipment, request.user, target=target)
        except StageError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        if note and outcome.advanced:
            outcome.shipment.clearance_events.filter(stage=outcome.stage).update(note=note)

        payload = milestone_payload(outcome.shipment)
        return Response(
            {
                **payload,
                "advanced": outcome.advanced,
                "blockers": [blocker.as_dict() for blocker in outcome.blockers]
                or payload["blockers"],
            },
            status=(status.HTTP_200_OK if outcome.advanced else status.HTTP_409_CONFLICT),
        )


class ShipmentDemurrageSettingsView(APIView):
    """Read or update ATA, free days, and the explicit daily demurrage rate."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipments"])
    def get(self, request, shipment_id: int):
        return Response(demurrage_payload(self.get_shipment(request, shipment_id)))

    @extend_schema(
        request=DemurrageSettingsInputSerializer,
        responses={status.HTTP_200_OK: dict},
        tags=["Shipments"],
    )
    def patch(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        serializer = DemurrageSettingsInputSerializer(data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        update_fields = []
        if "ata_date" in data:
            shipment.ata_date = data["ata_date"]
            update_fields.append("ata_date")
        if "free_days_allowed" in data:
            shipment.free_days_allowed = data["free_days_allowed"]
            update_fields.append("free_days_allowed")
        if "daily_demurrage_rate" in data:
            shipment.daily_demurrage_rate = data["daily_demurrage_rate"]
            update_fields.append("daily_demurrage_rate")
        if update_fields:
            shipment.save(update_fields=update_fields)
        return Response(demurrage_payload(shipment))


class _ExportView(APIView):
    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(
            shipments_for_request(request).prefetch_related(
                "documents__extraction_runs",
                "documents__field_verifications",
                "check_runs",
                "discrepancy_resolutions",
                "clearance_events__actor",
            ),
            pk=shipment_id,
        )

    def deliver(self, body: str, *, filename: str, content_type: str) -> HttpResponse:
        response = HttpResponse(body, content_type=content_type)
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response


class ShipmentExportPackView(_ExportView):
    """Pre-export gates, blockers, and the three gated downloads."""

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipments"])
    def get(self, request, shipment_id: int):
        return Response(export_readiness(self.get_shipment(request, shipment_id)))


class ShipmentExportCsvView(_ExportView):
    """Customs entry declaration data, gated by the export pack."""

    @extend_schema(responses={status.HTTP_200_OK: str}, tags=["Shipments"])
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        try:
            body = customs_entry_csv(shipment)
        except ExportBlocked as exc:
            return Response({"blockers": exc.blockers}, status=status.HTTP_409_CONFLICT)
        return self.deliver(
            body,
            filename=f"{shipment.reference}-customs-entry.csv",
            content_type="text/csv; charset=utf-8",
        )


class ShipmentAuditReportView(_ExportView):
    """Compliance and audit trail report as JSON."""

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipments"])
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        try:
            body = audit_report(shipment)
        except ExportBlocked as exc:
            return Response({"blockers": exc.blockers}, status=status.HTTP_409_CONFLICT)
        return self.deliver(
            body,
            filename=f"{shipment.reference}-audit-report.json",
            content_type="application/json",
        )


class ShipmentPreflightView(APIView):
    """Run the eight deterministic KRA pre-flight checks and persist the report."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=None,
        responses={status.HTTP_201_CREATED: dict},
        tags=["Shipment pre-flight"],
    )
    def post(self, request, shipment_id: int):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        run = run_preflight(shipment, actor=request.user)
        return Response(report_payload(run), status=status.HTTP_201_CREATED)


class ShipmentPreflightLatestView(APIView):
    """The pre-flight that speaks for this file: the newest one."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipment pre-flight"])
    def get(self, request, shipment_id: int):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        run = latest_preflight(shipment)
        if run is None:
            raise NotFound("No KRA pre-flight has run for this shipment yet.")
        return Response(report_payload(run))


class ShipmentPreflightReportView(_ExportView):
    """The latest pre-flight report as a file, for the entry pack."""

    @extend_schema(responses={status.HTTP_200_OK: dict}, tags=["Shipment pre-flight"])
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        run = latest_preflight(shipment)
        if run is None:
            raise NotFound("No KRA pre-flight has run for this shipment yet.")
        body = json.dumps(report_payload(run), indent=2, cls=DjangoJSONEncoder) + "\n"
        return self.deliver(
            body,
            filename=f"{shipment.reference}-preflight-report.json",
            content_type="application/json",
        )


class ShipmentCostSummaryView(_ExportView):
    """Importer landed-cost quote summary as CSV."""

    @extend_schema(responses={status.HTTP_200_OK: str}, tags=["Shipments"])
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        try:
            body = cost_summary_csv(shipment)
        except ExportBlocked as exc:
            return Response({"blockers": exc.blockers}, status=status.HTTP_409_CONFLICT)
        return self.deliver(
            body,
            filename=f"{shipment.reference}-landed-cost.csv",
            content_type="text/csv; charset=utf-8",
        )
