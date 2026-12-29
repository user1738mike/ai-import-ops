"""Inbox API: the queue, the webhook, and the three ways to empty it."""

from __future__ import annotations

import hashlib
import hmac
import logging
from uuid import UUID

from django.conf import settings as django_settings
from django.core.paginator import Paginator
from django.db.models import Count, Min, Q, Sum
from django.http import FileResponse, Http404
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import InboxSettings, WorkspaceMembership
from apps.accounts.services import active_workspace_for_request
from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES, canonical_document_type
from apps.inbox.models import (
    InboxAttachment,
    InboxAttachmentProcessingStatus,
    InboxMessage,
    InboxProcessingStatus,
    InboxStatus,
)
from apps.inbox.serializers import (
    AttachToShipmentSerializer,
    InboxAttachmentSerializer,
    InboxMessageSerializer,
    ReclassifySerializer,
    ShipmentFromInboxSerializer,
)
from apps.inbox.services.ingest import (
    IncomingFile,
    activity_for_workspace,
    attach_to_shipment,
    create_message,
    create_shipment_from_message,
    extracted_metadata_for_message,
    scan_attachment,
    shipment_groups_for_workspace,
    triage_message,
)
from apps.inbox.services.mailbox import MailboxError, test_imap_connection
from apps.shipments.access import shipments_for_request
from apps.shipments.serializers import ShipmentSerializer

logger = logging.getLogger(__name__)

MAX_FORWARD_BYTES = getattr(django_settings, "INBOX_MAX_ATTACHMENT_BYTES", 25 * 1024 * 1024)
MAX_FORWARD_PAYLOAD_BYTES = getattr(django_settings, "INBOX_MAX_PAYLOAD_BYTES", 25 * 1024 * 1024)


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


def viewer_role(request) -> str | None:
    """The caller's role in the active workspace, for permission-gated views."""
    workspace = active_workspace_for_request(request)
    if workspace is None or not getattr(request, "user", None) or not request.user.is_authenticated:
        return None
    membership = (
        WorkspaceMembership.objects.filter(workspace=workspace, user=request.user)
        .only("role")
        .first()
    )
    return membership.role if membership else None


def can_view_dismissed(request) -> bool:
    """Dismissed mail is an audit view, not a queue: owners and admins only."""
    return viewer_role(request) in (
        WorkspaceMembership.Role.OWNER,
        WorkspaceMembership.Role.ADMIN,
    )


def enqueue_inbox_processing(message: InboxMessage) -> bool:
    """Hand classification/triage to the worker without blocking the webhook.

    In eager mode (tests, single-process deploys) the work runs inline so the
    response still describes the finished triage; otherwise it is queued on
    commit, when the row is visible to the worker's connection.

    A broker outage must never fail ingestion: the message is already stored
    pending, so an enqueue failure is logged and swallowed — the clerk's
    Retry action (or the next worker sweep) re-queues it once the broker is
    back. Returns True when the work was queued or ran.
    """
    from django.db import transaction

    from apps.inbox.tasks import process_inbox_message as process_task

    def queue() -> None:
        process_task.delay(message.pk)

    try:
        if getattr(django_settings, "CELERY_TASK_ALWAYS_EAGER", False):
            process_task.run(message.pk)
        else:
            transaction.on_commit(queue)
    except Exception:
        logger.exception(
            "Could not queue inbox processing for message %s; left pending for retry.",
            message.pk,
        )
        return False
    return True


class InboxListView(APIView):
    """Mail waiting for a clerk, with its attachments and the suggested owner.

    Search (``q``), status filters and pagination are server-side: the queue
    can hold more mail than a browser should hold in memory. ``counts``
    always describe the whole workspace queue — not the current filter — so
    the rail badge stays honest while a clerk searches.
    """

    permission_classes = (IsAuthenticated,)

    FILTERS = ("waiting", "unprocessed", "needs_review", "matched", "dismissed", "all")

    @extend_schema(responses=InboxMessageSerializer(many=True), tags=["Inbox"])
    def get(self, request):
        params = request.query_params
        status_filter = (params.get("status") or "waiting").lower()
        if status_filter not in self.FILTERS:
            raise ValidationError({"status": f"Choose one of: {', '.join(self.FILTERS)}."})
        privileged = can_view_dismissed(request)
        if status_filter == "dismissed" and not privileged:
            raise PermissionDenied("Dismissed messages are visible to workspace owners and admins.")
        try:
            page_number = max(1, int(params.get("page") or 1))
            page_size = min(max(int(params.get("page_size") or 25), 1), 100)
        except (TypeError, ValueError) as exc:
            raise ValidationError({"page": "Page and page size must be numbers."}) from exc

        base = messages_for_request(request)
        waiting = base.filter(status__in=(InboxStatus.UNPROCESSED, InboxStatus.CLASSIFIED))
        needs_review_qs = waiting.annotate(
            min_confidence=Min("attachments__classification_confidence"),
            blank_types=Count(
                "attachments", filter=Q(attachments__document_type=""), distinct=True
            ),
        ).filter(Q(blank_types__gt=0) | Q(min_confidence__isnull=True) | Q(min_confidence__lt=0.8))
        # Processing health and duplicate copies are part of the queue's
        # operational summary: a clerk deciding what to touch first needs
        # the failures and the repeats counted here, not discovered by
        # scrolling. Duplicates count *extra* copies of a hash already in
        # the waiting queue.
        duplicate_groups = (
            InboxAttachment.objects.filter(inbox_message__in=waiting.values("pk"), file_hash__gt="")
            .values("file_hash")
            .annotate(copies=Count("pk"))
            .filter(copies__gt=1)
        )
        counts = {
            "unprocessed": waiting.filter(status=InboxStatus.UNPROCESSED).count(),
            "waiting": waiting.count(),
            "needs_review": needs_review_qs.count(),
            "matched": base.filter(status=InboxStatus.MATCHED).count(),
            "dismissed": base.filter(status=InboxStatus.DISMISSED).count() if privileged else 0,
            "attachments": waiting.aggregate(total=Sum("attachment_count"))["total"] or 0,
            "processing_pending": waiting.filter(
                processing_status__in=(
                    InboxProcessingStatus.PENDING,
                    InboxProcessingStatus.PROCESSING,
                )
            ).count(),
            "processing_failed": waiting.filter(
                Q(processing_status=InboxProcessingStatus.FAILED)
                | Q(processing_error__gt="")
                | Q(attachments__processing_status=InboxAttachmentProcessingStatus.FAILED)
            )
            .distinct()
            .count(),
            "duplicate_attachments": sum(int(row["copies"]) - 1 for row in duplicate_groups),
            "can_view_dismissed": privileged,
        }

        if status_filter == "waiting":
            queryset = waiting
        elif status_filter == "unprocessed":
            queryset = base.filter(status=InboxStatus.UNPROCESSED)
        elif status_filter == "needs_review":
            queryset = needs_review_qs
        elif status_filter == "matched":
            queryset = base.filter(status=InboxStatus.MATCHED)
        elif status_filter == "dismissed":
            queryset = base.filter(status=InboxStatus.DISMISSED)
        else:
            queryset = base if privileged else base.exclude(status=InboxStatus.DISMISSED)

        search = (params.get("q") or params.get("search") or "").strip()
        if search:
            # B/L, invoice, container and importer are often only in the
            # packet text until a clerk files it, so a database-only search
            # would miss exactly the packets being searched for. Search runs
            # over the status-filtered queue, then pagination applies to the
            # surviving ids.
            needle = "".join(ch for ch in search.lower() if ch.isalnum())
            matched_ids: list[int] = []
            for message in queryset.select_related("matched_shipment").prefetch_related(
                "attachments"
            ):
                haystacks = [message.subject, message.from_email]
                if message.matched_shipment_id:
                    haystacks += [
                        message.matched_shipment.reference,
                        message.matched_shipment.importer_name,
                        message.matched_shipment.bill_or_awb_number,
                    ]
                haystacks += [a.filename for a in message.attachments.all()]
                haystacks += [a.file_hash for a in message.attachments.all()]
                metadata = extracted_metadata_for_message(message)
                for value in metadata.values():
                    if isinstance(value, list):
                        haystacks += [str(item) for item in value]
                    elif isinstance(value, dict):
                        haystacks += [str(item) for item in value.values()]
                    else:
                        haystacks.append(str(value))
                if any(
                    needle and needle in "".join(ch for ch in str(item).lower() if ch.isalnum())
                    for item in haystacks
                ):
                    matched_ids.append(message.pk)
            queryset = base.filter(pk__in=matched_ids)

        queryset = queryset.order_by("-received_at", "-pk")
        paginator = Paginator(queryset, page_size)
        try:
            page = paginator.page(page_number)
        except Exception as exc:
            raise ValidationError({"page": "That page does not exist."}) from exc
        serializer = InboxMessageSerializer(
            page.object_list, many=True, context={"request": request}
        )
        return Response(
            {
                "results": serializer.data,
                "counts": counts,
                "pagination": {
                    "page": page_number,
                    "page_size": page_size,
                    "total": paginator.count,
                    "total_pages": paginator.num_pages,
                    "has_next": page.has_next(),
                    "has_previous": page.has_previous(),
                    "next_page": page.next_page_number() if page.has_next() else None,
                    "previous_page": page.previous_page_number() if page.has_previous() else None,
                },
            }
        )


class InboxGroupsView(APIView):
    """Waiting packets grouped by the shipment they appear to belong to."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=dict, tags=["Inbox"])
    def get(self, request):
        workspace = active_workspace_for_request(request)
        return Response(shipment_groups_for_workspace(workspace))


class InboxActivityView(APIView):
    """Recent inbox evidence: received, classified, matched, corrected, failed."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=dict, tags=["Inbox"])
    def get(self, request):
        try:
            limit = min(max(int(request.query_params.get("limit") or 30), 1), 100)
        except (TypeError, ValueError) as exc:
            raise ValidationError({"limit": "Limit must be a number."}) from exc
        workspace = active_workspace_for_request(request)
        return Response(activity_for_workspace(workspace, limit=limit))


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
        self._verify_signature(request)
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
        if sum(upload.size or 0 for upload in uploads) > MAX_FORWARD_PAYLOAD_BYTES:
            raise ValidationError(
                {
                    "files": (
                        f"Payload is larger than {MAX_FORWARD_PAYLOAD_BYTES // (1024 * 1024)} MB."
                    )
                }
            )
        files: list[IncomingFile] = []
        rejected: list[dict] = []
        for upload in uploads:
            filename = upload.name or "attachment.pdf"
            if upload.size > MAX_FORWARD_BYTES:
                rejected.append(
                    {
                        "filename": filename,
                        "error": (
                            f"{filename} is larger than "
                            f"{MAX_FORWARD_BYTES // (1024 * 1024)} MB."
                        ),
                    }
                )
                continue
            content = upload.read()
            try:
                scan_attachment(content, filename)
            except ValueError as exc:
                rejected.append({"filename": filename, "error": str(exc)})
                continue
            files.append(
                IncomingFile(
                    filename=filename,
                    content=content,
                    content_type=upload.content_type or "application/pdf",
                )
            )
        if not uploads:
            raise ValidationError({"files": "Attach at least one PDF."})
        if not files:
            details = (
                "; ".join(item["error"] for item in rejected) or "No supported PDF was attached."
            )
            raise ValidationError({"files": details})

        provider_message_id = str(request.data.get("message_id") or "")
        message = create_message(
            workspace=settings_row.workspace,
            source="forward",
            from_email=str(request.data.get("from_email") or request.data.get("from") or ""),
            subject=str(request.data.get("subject") or "Forwarded documents"),
            message_id=provider_message_id,
            raw_headers={
                "to": recipient,
                "received_via": "forwarding-address",
            },
            files=files,
            classify=False,
        )
        if message is None:
            # A provider retry gets the message it already delivered, not an
            # error it would retry forever — and never a second copy.
            existing = InboxMessage.objects.filter(
                workspace=settings_row.workspace, message_id=provider_message_id
            ).first()
            if existing is None:
                raise ValidationError({"message_id": "This message was already received."})
            if existing.processing_status in ("pending", "failed"):
                enqueue_inbox_processing(existing)
                existing.refresh_from_db()
            payload = InboxMessageSerializer(existing, context={"request": request}).data
            payload["duplicate"] = True
            payload["rejected_attachments"] = rejected
            payload["triage"] = {
                "status": existing.status,
                "reason": "This message was already received.",
                "created_shipment": None,
            }
            return Response(payload, status=status.HTTP_200_OK)

        settings_row.last_ingested_at = message.received_at
        settings_row.save(update_fields=["last_ingested_at"])
        enqueue_inbox_processing(message)
        message.refresh_from_db()

        payload = InboxMessageSerializer(message, context={"request": request}).data
        payload["rejected_attachments"] = rejected
        payload["triage"] = {
            "status": message.status,
            "reason": (
                "Processing queued."
                if message.processing_status == "pending"
                else "Message processed."
            ),
            "created_shipment": (
                message.matched_shipment.reference
                if message.matched_shipment and message.matched_shipment.created_from_inbox
                else None
            ),
        }
        return Response(payload, status=status.HTTP_201_CREATED)

    @staticmethod
    def _verify_signature(request) -> None:
        """Verify the provider HMAC when a webhook secret is configured.

        Empty secret = tokenised-address-only onboarding (the default). With
        a secret set, deliveries must carry ``X-Inbox-Signature: sha256=...``
        over the raw body; anything else is refused before parsing spends
        effort on it.
        """
        secret = (getattr(django_settings, "INBOX_WEBHOOK_SECRET", "") or "").strip()
        if not secret:
            return
        provided = (
            request.headers.get("X-Inbox-Signature") or request.headers.get("X-Signature") or ""
        ).strip()
        if provided.startswith("sha256="):
            provided = provided[len("sha256=") :]
        expected = hmac.new(secret.encode(), request.body, hashlib.sha256).hexdigest()
        if not provided or not hmac.compare_digest(expected, provided.lower()):
            raise PermissionDenied("Webhook signature is missing or invalid.")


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
                bill_or_awb_number=str(data.get("bill_or_awb_number") or ""),
                port_of_loading=str(data.get("port_of_loading") or ""),
                port_of_discharge=str(data.get("port_of_discharge") or ""),
                ata_date=data.get("ata_date"),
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
        if attachment.extraction_run_id and attachment.document_type != document_type:
            raise ValidationError(
                {
                    "document_type": (
                        "This attachment is already filed; correct the document "
                        "inside its shipment instead."
                    )
                }
            )
        if (
            attachment.reclassified_by_id
            and attachment.document_type
            and attachment.document_type != document_type
        ):
            raise ValidationError(
                {
                    "document_type": (
                        "A clerk has already verified this classification; "
                        "it is not overwritten silently."
                    )
                }
            )
        attachment.document_type = document_type
        # A clerk's decision is not a confidence: it is the answer. The
        # decision-maker and the moment are recorded with it.
        attachment.classification_confidence = 1
        attachment.reclassified_by = request.user
        attachment.reclassified_at = timezone.now()
        if not attachment.extraction_run_id:
            attachment.processing_status = "classified"
            attachment.processing_error = ""
        attachment.save(
            update_fields=[
                "classification_confidence",
                "document_type",
                "processing_error",
                "processing_status",
                "reclassified_at",
                "reclassified_by",
            ]
        )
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
    """One message in full, and dismissing it.

    Dismissal leaves the queue and keeps its attachments for audit; the
    detail read is what the inbox screen refreshes after an action.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=InboxMessageSerializer, tags=["Inbox"])
    def get(self, request, message_id: int):
        message = get_message(request, message_id)
        return Response(InboxMessageSerializer(message, context={"request": request}).data)

    @extend_schema(responses={204: None}, tags=["Inbox"])
    def delete(self, request, message_id: int):
        message = get_message(request, message_id)
        message.status = InboxStatus.DISMISSED
        message.save(update_fields=["status"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class InboxRetryView(APIView):
    """Re-run classification and triage for a message that failed or stalled."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses=InboxMessageSerializer, tags=["Inbox"])
    def post(self, request, message_id: int):
        message = get_message(request, message_id)
        if message.status == InboxStatus.DISMISSED:
            raise ValidationError({"status": "A dismissed message cannot be retried."})
        enqueue_inbox_processing(message)
        message.refresh_from_db()
        return Response(InboxMessageSerializer(message, context={"request": request}).data)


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
                "security_mode": settings_row.imap_security_mode,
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
        if request.data.get("disconnect"):
            settings_row.mode = InboxSettings.Mode.FORWARD
            settings_row.imap_password = ""
            settings_row.save()
            return Response(self._payload(settings_row))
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
            if "security_mode" in imap:
                security_mode = str(imap.get("security_mode") or "ssl").strip().lower()
                if security_mode not in InboxSettings.ImapSecurityMode.values:
                    raise ValidationError(
                        {
                            "imap.security_mode": (
                                "Choose one of: "
                                f"{', '.join(InboxSettings.ImapSecurityMode.values)}."
                            )
                        }
                    )
                settings_row.imap_security_mode = security_mode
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


class InboxSettingsTestConnectionView(APIView):
    """Probe the IMAP mailbox with form values, falling back to the saved ones.

    The password may be submitted for the test but is never saved by this
    endpoint and never returned. Blank form fields mean "use what is saved".
    """

    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    @extend_schema(request=dict, responses=dict, tags=["Inbox"])
    def post(self, request):
        helper = InboxSettingsView()
        settings_row = helper._settings(request)
        imap = request.data.get("imap") or {}
        if not isinstance(imap, dict):
            imap = {}
        host = str(imap.get("host") or settings_row.imap_host or "").strip()
        username = str(imap.get("username") or settings_row.imap_username or "").strip()
        password = str(imap.get("password") or settings_row.imap_password or "")
        security_mode = (
            str(imap.get("security_mode") or settings_row.imap_security_mode or "ssl")
            .strip()
            .lower()
        )
        if security_mode not in InboxSettings.ImapSecurityMode.values:
            raise ValidationError(
                {
                    "imap.security_mode": (
                        "Choose one of: " f"{', '.join(InboxSettings.ImapSecurityMode.values)}."
                    )
                }
            )
        raw_port = imap.get("port", settings_row.imap_port)
        try:
            port = int(raw_port) if raw_port not in (None, "") else None
        except (TypeError, ValueError) as exc:
            raise ValidationError({"imap.port": "Use a port number."}) from exc
        try:
            test_imap_connection(host, port, username, password, security_mode)
        except MailboxError as exc:
            raise ValidationError({"imap": str(exc)}) from exc
        return Response({"ok": True, "message": "Connection succeeded."})


__all__ = [
    "InboxActivityView",
    "InboxAttachmentFileView",
    "InboxAttachView",
    "InboxCreateShipmentView",
    "InboxDismissView",
    "InboxForwardView",
    "InboxGroupsView",
    "InboxListView",
    "InboxReclassifyView",
    "InboxRetryView",
    "InboxSettingsTestConnectionView",
    "InboxSettingsView",
    "get_attachment",
    "get_message",
    "messages_for_request",
]
