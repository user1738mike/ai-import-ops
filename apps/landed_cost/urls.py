"""Tariff search endpoint (mounted at /api/tariffs/)."""

from django.urls import path

from apps.landed_cost.views import TariffSearchView

urlpatterns = [
    path("search/", TariffSearchView.as_view(), name="tariff-search"),
]
