from django.urls import path
from django.views.generic.base import RedirectView

from apps.shipments.views_ui import (
    OnboardingCheckView,
    OnboardingStartView,
    OnboardingUploadView,
    ShipmentDetailView,
    ShipmentExportView,
    ShipmentListView,
)

app_name = "ui"

urlpatterns = [
    path(
        "",
        RedirectView.as_view(pattern_name="ui:shipment_list"),
        name="home",
    ),
    path("shipments/", ShipmentListView.as_view(), name="shipment_list"),
    path("shipments/export.csv", ShipmentExportView.as_view(), name="shipment_export"),
    path(
        "shipments/<int:pk>/",
        ShipmentDetailView.as_view(),
        name="shipment_detail",
    ),
    path(
        "onboarding/",
        OnboardingStartView.as_view(),
        name="onboarding_start",
    ),
    path(
        "onboarding/<int:shipment_id>/upload/",
        OnboardingUploadView.as_view(),
        name="onboarding_upload",
    ),
    path(
        "onboarding/<int:shipment_id>/check/",
        OnboardingCheckView.as_view(),
        name="onboarding_check",
    ),
]
