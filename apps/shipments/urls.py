"""Shipment and compliance-run API routes."""

from django.urls import path
from rest_framework.routers import DefaultRouter

from apps.documents.views import DocumentUploadView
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
    *shipment_router.urls,
]
