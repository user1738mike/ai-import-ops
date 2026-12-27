"""Shipment and compliance-run API routes."""

from django.urls import path
from rest_framework.routers import DefaultRouter

from apps.compliance.views import (
    ShipmentDiscrepancyListView,
    ShipmentDiscrepancyResolveView,
)
from apps.documents.views import DocumentUploadView
from apps.landed_cost.views import ShipmentLandedCostView
from apps.shipments.views import CheckRunView, ShipmentViewSet

shipment_router = DefaultRouter()
shipment_router.register("", ShipmentViewSet, basename="shipment")

urlpatterns = [
    path(
        "<int:shipment_id>/documents/",
        DocumentUploadView.as_view(),
        name="shipment-document-upload",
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
    *shipment_router.urls,
]
