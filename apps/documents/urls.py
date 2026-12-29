"""Document API routes."""

from django.urls import path

from apps.documents.views import (
    ConfirmFieldView,
    CorrectFieldView,
    DocumentDeleteView,
    DocumentFileView,
    DocumentUploadView,
    ManualFieldEntryView,
    OverrideDiscrepancyView,
)

urlpatterns = [
    path("upload/", DocumentUploadView.as_view(), name="document-upload"),
    path(
        "<int:document_id>/",
        DocumentDeleteView.as_view(),
        name="document-delete",
    ),
    path(
        "<int:document_id>/file/",
        DocumentFileView.as_view(),
        name="document-file",
    ),
    path(
        "<int:document_id>/fields/manual/",
        ManualFieldEntryView.as_view(),
        name="document-field-manual",
    ),
    path(
        "<int:document_id>/fields/<str:field_name>/confirm/",
        ConfirmFieldView.as_view(),
        name="document-field-confirm",
    ),
    path(
        "<int:document_id>/fields/<str:field_name>/correct/",
        CorrectFieldView.as_view(),
        name="document-field-correct",
    ),
    path(
        "<int:document_id>/fields/<str:field_name>/override/",
        OverrideDiscrepancyView.as_view(),
        name="document-field-override",
    ),
]
