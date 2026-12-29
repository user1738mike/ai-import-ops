"""Supplier layout library routes, mounted at /api/settings/layouts/."""

from django.urls import path

from apps.documents.layout_views import (
    MarkDocumentLayoutView,
    SupplierLayoutDetailView,
    SupplierLayoutListView,
    SupplierLayoutRelearnView,
)

urlpatterns = [
    path("", SupplierLayoutListView.as_view(), name="supplier-layout-list"),
    path(
        "from-document/",
        MarkDocumentLayoutView.as_view(),
        name="supplier-layout-from-document",
    ),
    path("<int:pk>/", SupplierLayoutDetailView.as_view(), name="supplier-layout-delete"),
    path(
        "<int:pk>/relearn/",
        SupplierLayoutRelearnView.as_view(),
        name="supplier-layout-relearn",
    ),
]
