"""Pre-shipment simulator endpoints (mounted at /api/simulator/)."""

from django.urls import path

from apps.landed_cost.views import SimulatorConvertView, SimulatorValuationView

app_name = "simulator"

urlpatterns = [
    path(
        "landed-cost/",
        SimulatorValuationView.as_view(),
        name="simulator-landed-cost",
    ),
    path(
        "convert-to-shipment/",
        SimulatorConvertView.as_view(),
        name="simulator-convert-to-shipment",
    ),
]
