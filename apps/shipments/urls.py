"""Shipment and compliance-run API routes."""

from django.urls import path
from rest_framework.routers import DefaultRouter

from apps.compliance.views import (
    ShipmentDiscrepancyFlagPatternView,
    ShipmentDiscrepancyListView,
    ShipmentDiscrepancyRecommendationView,
    ShipmentDiscrepancyResolveView,
)
from apps.documents.views import DocumentUploadView
from apps.landed_cost.views import ShipmentLandedCostView
from apps.portal.views import ClientLinkView
from apps.shipments.views import (
    CheckRunView,
    ShipmentAuditReportView,
    ShipmentCostSummaryView,
    ShipmentDemurrageSettingsView,
    ShipmentExportCsvView,
    ShipmentExportPackView,
    ShipmentExportView,
    ShipmentFacetsView,
    ShipmentIngestView,
    ShipmentPreflightLatestView,
    ShipmentPreflightReportView,
    ShipmentPreflightView,
    ShipmentStageView,
    ShipmentSummaryView,
    ShipmentViewSet,
)

shipment_router = DefaultRouter()
shipment_router.register("", ShipmentViewSet, basename="shipment")

urlpatterns = [
    path("summary/", ShipmentSummaryView.as_view(), name="shipment-summary"),
    path("facets/", ShipmentFacetsView.as_view(), name="shipment-facets"),
    path("export/", ShipmentExportView.as_view(), name="shipment-export"),
    path("ingest/", ShipmentIngestView.as_view(), name="shipment-ingest"),
    path(
        "<int:shipment_id>/client-link/",
        ClientLinkView.as_view(),
        name="shipment-client-link",
    ),
    path(
        "<int:shipment_id>/documents/",
        DocumentUploadView.as_view(),
        name="shipment-document-upload",
    ),
    path(
        "<int:shipment_id>/stage/",
        ShipmentStageView.as_view(),
        name="shipment-stage",
    ),
    path(
        "<int:shipment_id>/demurrage-settings/",
        ShipmentDemurrageSettingsView.as_view(),
        name="shipment-demurrage-settings",
    ),
    path(
        "<int:shipment_id>/export-pack/",
        ShipmentExportPackView.as_view(),
        name="shipment-export-pack",
    ),
    path(
        "<int:shipment_id>/export/csv/",
        ShipmentExportCsvView.as_view(),
        name="shipment-export-csv",
    ),
    path(
        "<int:shipment_id>/export/audit-report/",
        ShipmentAuditReportView.as_view(),
        name="shipment-export-audit-report",
    ),
    path(
        "<int:shipment_id>/export/cost-summary/",
        ShipmentCostSummaryView.as_view(),
        name="shipment-export-cost-summary",
    ),
    path(
        "<int:shipment_id>/preflight/",
        ShipmentPreflightView.as_view(),
        name="shipment-preflight",
    ),
    path(
        "<int:shipment_id>/preflight/latest/",
        ShipmentPreflightLatestView.as_view(),
        name="shipment-preflight-latest",
    ),
    path(
        "<int:shipment_id>/export/preflight-report/",
        ShipmentPreflightReportView.as_view(),
        name="shipment-export-preflight-report",
    ),
    path(
        "<int:shipment_id>/check/",
        CheckRunView.as_view(),
        name="shipment-check",
    ),
    path(
        "<int:shipment_id>/landed-cost/",
        ShipmentLandedCostView.as_view(),
        name="shipment-landed-cost",
    ),
    path(
        "<int:shipment_id>/discrepancies/",
        ShipmentDiscrepancyListView.as_view(),
        name="shipment-discrepancies",
    ),
    path(
        "<int:shipment_id>/discrepancies/<str:finding_key>/resolve/",
        ShipmentDiscrepancyResolveView.as_view(),
        name="shipment-discrepancy-resolve",
    ),
    path(
        "<int:shipment_id>/discrepancies/<str:finding_key>/recommendation/",
        ShipmentDiscrepancyRecommendationView.as_view(),
        name="shipment-discrepancy-recommendation",
    ),
    path(
        "<int:shipment_id>/discrepancies/<str:finding_key>/flag-pattern/",
        ShipmentDiscrepancyFlagPatternView.as_view(),
        name="shipment-discrepancy-flag-pattern",
    ),
    *shipment_router.urls,
]
