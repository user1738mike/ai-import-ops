"""Portal endpoints: two for the agent, three for whoever holds the link.

The public three are the only unauthenticated writes in the project, so they are
written defensively: the token is the entire authorisation, a revoked link dies
immediately, and every response is built from client-safe fields only.
"""

from __future__ import annotations

import logging

from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import active_workspace_for_request
from apps.documents.extractors.errors import ExtractionError
from apps.documents.services.upload import save_uploaded_document
from apps.portal.models import AgentNotification, ClientPortalLink, PortalQuestion
from apps.portal.serializers import (
    AgentNotificationSerializer,
    ClientPortalLinkSerializer,
    PortalDocumentSerializer,
    PortalQuestionSerializer,
    PortalUploadSerializer,
)
from apps.portal.services import document_label, notify_agent, portal_payload
from apps.shipments.access import shipments_for_request

logger = logging.getLogger(__name__)


class LinkWithdrawn(APIException):
    """The token is real but the agency has taken the link back."""

    status_code = status.HTTP_410_GONE
    default_detail = "This link has been withdrawn by your clearing agent."
    default_code = "link_withdrawn"


def _active_link(token) -> ClientPortalLink:
    """Resolve a token to a live link, or explain why it is not one."""
    link = get_object_or_404(
        ClientPortalLink.objects.select_related("shipment", "shipment__workspace"),
        token=token,
    )
    if not link.is_active:
        raise LinkWithdrawn()
    return link


class ClientLinkView(APIView):
    """Create (or rotate) and revoke the shareable link for one shipment."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int):
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(
        request=None,
        responses={status.HTTP_201_CREATED: ClientPortalLinkSerializer},
        tags=["Client portal"],
    )
    def post(self, request, shipment_id: int):
        """Make a link, or replace the live one so the old URL stops working."""
        shipment = self.get_shipment(request, shipment_id)
        with transaction.atomic():
            previous = ClientPortalLink.active_for(shipment)
            rotated = previous is not None
            if previous is not None:
                previous.revoke()
            link = ClientPortalLink.objects.create(
                shipment=shipment,
                created_by=request.user,
            )
        payload = ClientPortalLinkSerializer(link).data
        payload["rotated"] = rotated
        return Response(payload, status=status.HTTP_201_CREATED)

    @extend_schema(
        responses={status.HTTP_200_OK: ClientPortalLinkSerializer},
        tags=["Client portal"],
    )
    def delete(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        link = ClientPortalLink.active_for(shipment)
        if link is None:
            raise NotFound("There is no active client link to revoke.")
        link.revoke()
        return Response(ClientPortalLinkSerializer(link).data)


class _PortalView(APIView):
    """Shared plumbing for the token-only endpoints."""

    authentication_classes = ()
    permission_classes = (AllowAny,)

    def get_link(self, token) -> ClientPortalLink:
        return _active_link(token)


class PortalDetailView(_PortalView):
    """The read-only shipment summary an importer sees."""

    @extend_schema(responses={status.HTTP_200_OK: None}, tags=["Client portal"])
    def get(self, request, token):
        link = self.get_link(token)
        link.mark_viewed()
        return Response(portal_payload(link))


class PortalUploadView(_PortalView):
    """A missing document, uploaded into the agent's queue."""

    parser_classes = (MultiPartParser,)

    @extend_schema(
        request=PortalUploadSerializer,
        responses={status.HTTP_201_CREATED: PortalDocumentSerializer},
        tags=["Client portal"],
    )
    def post(self, request, token):
        link = self.get_link(token)
        serializer = PortalUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        document_type = serializer.validated_data["document_type"]
        uploaded_file = serializer.validated_data["file"]

        try:
            # No uploaded_by: the importer has no account, and inventing one
            # would put a person who cannot log in on the audit trail.
            document = save_uploaded_document(
                link.shipment,
                document_type,
                uploaded_file,
                uploaded_by=None,
            )
        except ExtractionError as exc:
            raise ValidationError({"file": str(exc)}) from exc

        label = document_label(document_type).lower()
        notify_agent(
            shipment=link.shipment,
            kind=AgentNotification.Kind.PORTAL_UPLOAD,
            title=f"{link.shipment.importer_name} uploaded a {label}",
            body=f"{document.original_filename} is waiting in the document queue.",
        )
        return Response(
            PortalDocumentSerializer(document).data,
            status=status.HTTP_201_CREATED,
        )


class PortalQuestionView(_PortalView):
    """A question from the importer, delivered to the agent inbox."""

    @extend_schema(
        request=PortalQuestionSerializer,
        responses={status.HTTP_201_CREATED: PortalQuestionSerializer},
        tags=["Client portal"],
    )
    def post(self, request, token):
        link = self.get_link(token)
        serializer = PortalQuestionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        question = PortalQuestion.objects.create(
            shipment=link.shipment,
            link=link,
            body=serializer.validated_data["body"],
            asked_by_name=serializer.validated_data.get("asked_by_name", ""),
        )
        notify_agent(
            shipment=link.shipment,
            kind=AgentNotification.Kind.PORTAL_QUESTION,
            title=f"{link.shipment.importer_name} asked a question",
            body=question.body,
        )
        return Response(
            {
                "body": question.body,
                "asked_by_name": question.asked_by_name,
                "created_at": question.created_at,
            },
            status=status.HTTP_201_CREATED,
        )


class NotificationListView(APIView):
    """Everything the client did that this workspace has not read yet."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        responses={status.HTTP_200_OK: AgentNotificationSerializer(many=True)},
        tags=["Client portal"],
    )
    def get(self, request):
        workspace = active_workspace_for_request(request)
        if workspace is None:
            return Response({"unread_count": 0, "notifications": []})
        queryset = AgentNotification.objects.filter(workspace=workspace).select_related("shipment")
        unread_count = queryset.filter(read_at__isnull=True).count()
        notifications = queryset[:20]
        return Response(
            {
                "unread_count": unread_count,
                "notifications": AgentNotificationSerializer(notifications, many=True).data,
            }
        )


class NotificationReadView(APIView):
    """Mark the client's activity as seen, so the badge can go quiet."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(request=None, responses={status.HTTP_200_OK: None}, tags=["Client portal"])
    def post(self, request):
        workspace = active_workspace_for_request(request)
        if workspace is None:
            return Response({"unread_count": 0, "marked": 0})
        marked = AgentNotification.objects.filter(
            workspace=workspace,
            read_at__isnull=True,
        ).update(read_at=timezone.now())
        return Response({"unread_count": 0, "marked": marked})
