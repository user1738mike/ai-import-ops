"""Inbox API: the queue, the webhook, and the three ways to empty it."""

from __future__ import annotations

import logging
from uuid import UUID

from django.http import FileResponse, Http404
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import InboxSettings
from apps.accounts.services import active_workspace_for_request
from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES, canonical_document_type
from apps.inbox.models import InboxAttachment, InboxMessage, InboxStatus
from apps.inbox.serializers import (
    AttachToShipmentSerializer,
    InboxAttachmentSerializer,
    InboxMessageSerializer,
    ReclassifySerializer,
    ShipmentFromInboxSerializer,
)
from apps.inbox.services.ingest import (
    IncomingFile,
    attach_to_shipment,
    create_message,
    create_shipment_from_message,
    triage_message,
)
from apps.shipments.access import shipments_for_request
from apps.shipments.serializers import ShipmentSerializer

logger = logging.getLogger(__name__)

MAX_FORWARD_BYTES = 25 * 1024 * 1024


def messages_for_request(request):
    """Inbox messages the caller's active workspace owns."""
    workspace = active_workspace_for_request(request)
    queryset = InboxMessage.objects.select_related("matched_shipment").prefetch_related(
        "attachments"
    )
    if workspace is None:
        return queryset.none()
    return queryset.filter(workspace=workspace)


def get_message(request, message_id: int) -> InboxMessage:
    message = messages_for_request(request).filter(pk=message_id).first()
    if message is None:
        raise NotFound("No inbox message with that id in this workspace.")
    return message


def get_attachment(request, attachment_id: int) -> InboxAttachment:
    attachment = (
        InboxAttachment.objects.select_related("inbox_message")
        .filter(pk=attachment_id, inbox_message__in=messages_for_request(request))
        .first()
    )
    if attachment is None:
        raise NotFound("No inbox attachment with that id in this workspace.")
    return attachment


class InboxListView(APIView):
    """Mail waiting for a clerk, with its attachments and the suggested owner.

    ``counts`` separates the three numbers the UI shows: ``unprocessed`` (no
    classification yet), ``waiting`` (unprocessed plus classified-but-unfiled —
    the queue the rail badges) and ``attachments`` (documents sitting in those
    messages, so an empty inbox cannot report a stray document count).
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=InboxMessageSerializer(many=True), tags=["Inbox"])
    def get(self, request):
        queryset = messages_for_request(request).exclude(status=InboxStatus.DISMISSED)
        waiting = queryset.filter(
            status__in=(InboxStatus.UNPROCESSED, InboxStatus.CLASSIFIED)
        ).order_by("-received_at", "-pk")
        serializer = InboxMessageSerializer(waiting, many=True, context={"request": request})
        return Response(
            {
                "results": serializer.data,
                "counts": {
                    "unprocessed": waiting.filter(status=InboxStatus.UNPROCESSED).count(),
                    "waiting": waiting.count(),
                    "attachments": sum(message.attachment_count for message in waiting),
                },
            }
        )


class InboxForwardView(APIView):
    """The forwarding-address webhook.

    Unauthenticated by design — a mail provider cannot hold a session — and
    therefore trusted only as far as the token in the recipient address, which
    names exactly one workspace. Anything it creates is flagged for review.
    """

    permission_classes = (AllowAny,)
    authentication_classes = ()
    parser_classes = (MultiPartParser, FormParser)

    @extend_schema(request=None, responses=InboxMessageSerializer, tags=["Inbox"])
    def post(self, request):
        recipient = str(request.data.get("to") or request.data.get("recipient") or "")
        token = _token_from_address(recipient)
        if token is None:
            raise ValidationError({"to": "Forward to this workspace's inbox address."})
        settings_row = (
            InboxSettings.objects.select_related("workspace").filter(forward_token=token).first()
        )
        if settings_row is None:
            raise ValidationError({"to": "That inbox address is not active."})

        uploads = request.FILES.getlist("files") or request.FILES.getlist("attachments")
        files: list[IncomingFile] = []
        for upload in uploads:
            if upload.size > MAX_FORWARD_BYTES:
                raise ValidationError({"files": f"{upload.name} is larger than 25 MB."})
            files.append(
                IncomingFile(
                    filename=upload.name or "attachment.pdf",
                    content=upload.read(),
                    content_type=upload.content_type or "application/pdf",
                )
            )
        if not files:
            raise ValidationError({"files": "Attach at least one PDF."})

        message = create_message(
            workspace=settings_row.workspace,
            source="forward",
            from_email=str(request.data.get("from_email") or request.data.get("from") or ""),
            subject=str(request.data.get("subject") or "Forwarded documents"),
            message_id=str(request.data.get("message_id") or ""),
            raw_headers={
                "to": recipient,
                "received_via": "forwarding-address",
            },
            files=files,
        )
        if message is None:
            raise ValidationError({"message_id": "This message was already received."})
        triage = triage_message(message)
        settings_row.last_ingested_at = message.received_at
        settings_row.save(update_fields=["last_ingested_at"])

        payload = InboxMessageSerializer(message, context={"request": request}).data
        payload["triage"] = {
            "status": triage.status,
            "reason": triage.reason,
            "created_shipment": (
                triage.created_shipment.reference if triage.created_shipment else None
            ),
        }
        return Response(payload, status=status.HTTP_201_CREATED)


def _token_from_address(address: str) -> UUID | None:
    """Pull the workspace token out of inbox+<uuid>@domain (or a bare address)."""
    candidate = address.strip()
    if "+" in candidate.split("@")[0]:
        candidate = candidate.split("@")[0].split("+", 1)[1]
    else:
        candidate = candidate.split("@")[0].removeprefix("inbox")
    try:
        return UUID(candidate.strip())
    except (ValueError, AttributeError):
        return None


class InboxCreateShipmentView(APIView):
    """Open a shipment from the documents a clerk selected."""

    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    @extend_schema(
        request=ShipmentFromInboxSerializer,
        responses={201: ShipmentSerializer},
        tags=["Inbox"],
    )
    def post(self, request, message_id: int):
        message = get_message(request, message_id)
        serializer = ShipmentFromInboxSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            shipment = create_shipment_from_message(
                message,
                data.get("attachment_ids") or None,
                created_by=request.user,
                reference=str(data.get("reference") or ""),
                importer_name=str(data.get("importer_name") or ""),
            )
        except ValueError as exc:
            raise ValidationError({"attachments": str(exc)}) from exc
        return Response(
            {
                "shipment": ShipmentSerializer(shipment, context={"request": request}).data,
                "message": InboxMessageSerializer(message, context={"request": request}).data,
            },
            status=status.HTTP_201_CREATED,
        )


class InboxAttachView(APIView):
    """File the message's documents against a shipment that already exists."""

    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    @extend_schema(request=AttachToShipmentSerializer, responses=dict, tags=["Inbox"])
    def post(self, request, message_id: int):
        message = get_message(request, message_id)
        serializer = AttachToShipmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        shipment = shipments_for_request(request).filter(pk=data["shipment_id"]).first()
        if shipment is None:
            raise NotFound("No shipment with that id in this workspace.")
        try:
            documents = attach_to_shipment(
                message,
                shipment,
                data.get("attachment_ids") or None,
                uploaded_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"attachments": str(exc)}) from exc
        return Response(
            {
                "shipment": ShipmentSerializer(shipment, context={"request": request}).data,
                "documents_attached": len(documents),
                "message": InboxMessageSerializer(message, context={"request": request}).data,
            }
        )


class InboxReclassifyView(APIView):
    """Override the classifier for one attachment."""

    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    @extend_schema(
        request=ReclassifySerializer, responses=InboxAttachmentSerializer, tags=["Inbox"]
    )
    def post(self, request, attachment_id: int):
        attachment = get_attachment(request, attachment_id)
        serializer = ReclassifySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            document_type = canonical_document_type(serializer.validated_data["document_type"])
        except ValueError as exc:
            raise ValidationError(
                {"document_type": f"Choose one of: {', '.join(CANONICAL_DOCUMENT_TYPES)}."}
            ) from exc
        attachment.document_type = document_type
        # A clerk's decision is not a confidence: it is the answer.
        attachment.classification_confidence = 1
        attachment.save(update_fields=["document_type", "classification_confidence"])
        triage = triage_message(attachment.inbox_message)
        return Response(
            {
                "attachment": InboxAttachmentSerializer(
                    attachment, context={"request": request}
                ).data,
                "suggested": triage.reason,
            }
        )


class InboxDismissView(APIView):
    """Dismiss a message: it leaves the queue and keeps its attachments for audit."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={204: None}, tags=["Inbox"])
    def delete(self, request, message_id: int):
        message = get_message(request, message_id)
        message.status = InboxStatus.DISMISSED
        message.save(update_fields=["status"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class InboxAttachmentFileView(APIView):
    """The stored PDF, for the preview pane and the raw-file escape hatch."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={(200, "application/pdf"): OpenApiTypes.BINARY}, tags=["Inbox"])
    def get(self, request, attachment_id: int):
        attachment = get_attachment(request, attachment_id)
        try:
            handle = attachment.file.open("rb")
        except FileNotFoundError as exc:
            raise Http404("The stored file is no longer on disk.") from exc
        response = FileResponse(
            handle,
            content_type=attachment.content_type or "application/pdf",
        )
        response["Content-Disposition"] = f'inline; filename="{attachment.filename}"'
        return response


class InboxSettingsView(APIView):
    """Read and write how this workspace receives documents by email."""

    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    def _settings(self, request) -> InboxSettings:
        workspace = active_workspace_for_request(request)
        if workspace is None:
            raise ValidationError({"workspace": "Activate a workspace first."})
        settings_row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
        return settings_row

    def _payload(self, settings_row: InboxSettings) -> dict:
        return {
            "mode": settings_row.mode,
            "forward_address": settings_row.forward_address,
            "imap": {
                "host": settings_row.imap_host,
                "port": settings_row.imap_port,
                "username": settings_row.imap_username,
                "password_set": bool(settings_row.imap_password),
            },
            "imap_configured": settings_row.imap_configured,
            "last_ingested_at": settings_row.last_ingested_at,
        }

    @extend_schema(responses=dict, tags=["Inbox"])
    def get(self, request):
        return Response(self._payload(self._settings(request)))

    @extend_schema(request=dict, responses=dict, tags=["Inbox"])
    def patch(self, request):
        settings_row = self._settings(request)
        mode = request.data.get("mode")
        if mode is not None:
            if mode not in (InboxSettings.Mode.values):
                raise ValidationError(
                    {"mode": f"Choose one of: {', '.join(InboxSettings.Mode.values)}."}
                )
            settings_row.mode = mode
        imap = request.data.get("imap") or {}
        if isinstance(imap, dict):
            if "host" in imap:
                settings_row.imap_host = str(imap.get("host") or "").strip()[:255]
            if "port" in imap:
                port = imap.get("port")
                if port in (None, ""):
                    settings_row.imap_port = None
                else:
                    try:
                        settings_row.imap_port = int(port)
                    except (TypeError, ValueError) as exc:
                        raise ValidationError({"imap.port": "Use a port number."}) from exc
            if "username" in imap:
                settings_row.imap_username = str(imap.get("username") or "").strip()[:255]
            if imap.get("password"):
                settings_row.imap_password = str(imap["password"])[:255]
        if settings_row.mode == InboxSettings.Mode.IMAP and not settings_row.imap_configured:
            raise ValidationError(
                {
                    "imap": "An IMAP mailbox needs a host, a username, and a password "
                    "before it can be polled."
                }
            )
        settings_row.save()
        return Response(self._payload(settings_row))


__all__ = [
    "InboxAttachmentFileView",
    "InboxAttachView",
    "InboxCreateShipmentView",
    "InboxDismissView",
    "InboxForwardView",
    "InboxListView",
    "InboxReclassifyView",
    "InboxSettingsView",
    "get_attachment",
    "get_message",
    "messages_for_request",
]
