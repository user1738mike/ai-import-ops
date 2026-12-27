"""Billing API routes."""

from django.urls import path

from apps.billing.views import BillingUsageView

urlpatterns = [
    path("usage/", BillingUsageView.as_view(), name="billing-usage"),
]
