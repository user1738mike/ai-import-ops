"""Supplier layout library endpoints, mounted at /api/settings/layouts/.

Tenant scope is the active workspace throughout: the list only ever shows
the caller's own layouts, and a layout or document from another workspace
answers 404 exactly as if it did not exist.
"""

from __future__ import annotations

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import active_workspace_for_request
from apps.documents.models import Document, SupplierLayout
from apps.documents.serializers import SupplierLayoutSerializer
from apps.documents.services.layouts import mark_document_layout, relearn_layout
from apps.shipments.access import shipments_for_request


def _workspace_or_400(request):
    workspace = active_workspace_for_request(request)
    if workspace is None:
        raise ValidationError({"workspace": "Activate a workspace first."})
    return workspace


def _layout_for_request(request, pk: int) -> SupplierLayout:
    return get_object_or_404(
        SupplierLayout,
        pk=pk,
        workspace=_workspace_or_400(request),
    )


class SupplierLayoutListView(APIView):
    """Every layout this workspace has learned, oldest supplier first."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=SupplierLayoutSerializer(many=True), tags=["Supplier Layouts"])
    def get(self, request):
        workspace = _workspace_or_400(request)
        layouts = SupplierLayout.objects.filter(workspace=workspace)
        return Response(SupplierLayoutSerializer(layouts, many=True).data)


class SupplierLayoutDetailView(APIView):
    """Delete one learned layout. Extraction runs keep their history (the FK
    is SET_NULL); the next document from that supplier simply re-learns it."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_204_NO_CONTENT: None}, tags=["Supplier Layouts"])
    def delete(self, request, pk: int):
        layout = _layout_for_request(request, pk)
        layout.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class SupplierLayoutRelearnView(APIView):
    """Reset a layout's confidence from the documents filed under it."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=SupplierLayoutSerializer, tags=["Supplier Layouts"])
    def post(self, request, pk: int):
        layout = _layout_for_request(request, pk)
        result = relearn_layout(layout)
        return Response(SupplierLayoutSerializer(result["layout"]).data)


class MarkDocumentLayoutView(APIView):
    """Learn a layout from one filed document (the Verify page action)."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request={"type": "object", "properties": {"document_id": {"type": "integer"}}},
        responses=SupplierLayoutSerializer,
        tags=["Supplier Layouts"],
    )
    def post(self, request):
        document_id = request.data.get("document_id")
        if not isinstance(document_id, int):
            raise ValidationError({"document_id": "Provide the document id to learn from."})
        document = get_object_or_404(
            Document.objects.select_related("shipment"),
            pk=document_id,
            shipment__in=shipments_for_request(request),
        )
        workspace = document.shipment.workspace
        if workspace is None:
            raise ValidationError(
                {"workspace": "This shipment has no workspace, so no layout can be learned for it."}
            )
        layout = mark_document_layout(workspace=workspace, document=document)
        return Response(
            SupplierLayoutSerializer(layout).data,
            status=status.HTTP_201_CREATED,
        )
