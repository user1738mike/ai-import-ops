"""Compliance status endpoints."""

from django.urls import path

from apps.compliance.views import ShipmentComplianceView

urlpatterns = [
    path(
        "shipments/<int:shipment_id>/",
        ShipmentComplianceView.as_view(),
        name="shipment-compliance-status",
    ),
]
