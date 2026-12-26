"""Workspace-aware access to shipments, retaining owner-only legacy files."""

from django.db.models import Q

from apps.accounts.services import active_workspace_for_request
from apps.shipments.models import Shipment


def shipments_for_request(request):
    queryset = Shipment.objects.all()
    workspace = active_workspace_for_request(request)
    if workspace is None:
        return queryset.filter(
            workspace__isnull=True,
            created_by=request.user,
        )
    return queryset.filter(
        Q(workspace=workspace)
        | Q(workspace__isnull=True, created_by=request.user)
    )
