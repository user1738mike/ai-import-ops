"""Document upload endpoint; extraction remains in the document pipeline."""

from __future__ import annotations

import logging

from django.db import transaction
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils.http import content_disposition_header
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.compliance.rules.weights import WEIGHT_KG_FACTORS
from apps.documents.extractors.errors import ExtractionError
from apps.documents.models import (
    Document,
    DocumentDeletion,
    DocumentFieldVerification,
    VerificationStatus,
)
from apps.documents.serializers import (
    DocumentDeletionSerializer,
    DocumentFieldVerificationSerializer,
    DocumentSerializer,
    DocumentUploadSerializer,
    FieldReviewInputSerializer,
    ManualFieldEntrySerializer,
)
from apps.documents.services.upload import save_uploaded_document
from apps.shipments.access import shipments_for_request
from apps.shipments.models import CheckRun, ClearanceStage
from apps.shipments.serializers import CheckRunSerializer
from apps.shipments.services.orchestration import run_check_for_shipment

logger = logging.getLogger(__name__)

# A document may be removed while the packet is still being assembled. Once the
# entry is lodged the filed evidence is what the declaration rests on, so the
# file stays put and the correction goes in as a new upload instead.
DELETABLE_STAGES = (ClearanceStage.PACKET_RECEIVED, ClearanceStage.VERIFIED)


class EvidenceLocked(APIException):
    """The shipment has moved past the point where evidence can be withdrawn."""

    status_code = status.HTTP_409_CONFLICT
    default_code = "evidence_locked"
    default_detail = (
        "This shipment is already lodged, so its source documents stay on file. "
        "Upload the corrected document instead."
    )


class DocumentUploadView(APIView):
    """Accept one PDF, run extraction, and persist both source and audit data."""

    parser_classes = (MultiPartParser,)
    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=DocumentUploadSerializer,
        responses={status.HTTP_201_CREATED: DocumentSerializer},
        tags=["Documents"],
    )
    def post(self, request, shipment_id: int | None = None):
        serializer = DocumentUploadSerializer(data=request.data)
        serializer.fields["shipment"].queryset = shipments_for_request(request)
        serializer.is_valid(raise_exception=True)
        uploaded_file = serializer.validated_data["file"]
        if shipment_id is None:
            shipment = serializer.validated_data.get("shipment")
            if shipment is None:
                raise ValidationError(
                    {"shipment": "Provide a shipment or use the nested upload route."}
                )
        else:
            shipment = get_object_or_404(
                shipments_for_request(request),
                pk=shipment_id,
            )
        document_type = serializer.validated_data["document_type"]

        try:
            document = save_uploaded_document(
                shipment,
                document_type,
                uploaded_file,
                uploaded_by=request.user,
            )
        except ExtractionError as exc:
            raise ValidationError({"file": str(exc)}) from exc

        return Response(
            DocumentSerializer(document).data,
            status=status.HTTP_201_CREATED,
        )


class DocumentFileView(APIView):
    """Stream a shipment PDF only to a user who can access its shipment."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: bytes}, tags=["Documents"])
    def get(self, request, document_id: int):
        document = get_object_or_404(
            Document.objects.filter(shipment__in=shipments_for_request(request)),
            pk=document_id,
        )
        if not document.file:
            raise ValidationError({"file": "The uploaded file is unavailable."})
        try:
            file_handle = document.file.open("rb")
        except (FileNotFoundError, OSError) as exc:
            raise ValidationError({"file": "The uploaded file is unavailable."}) from exc
        response = FileResponse(file_handle, content_type="application/pdf")
        response["Content-Disposition"] = content_disposition_header(
            False,
            document.original_filename,
        )
        response["X-Content-Type-Options"] = "nosniff"
        return response


class DocumentDeleteView(APIView):
    """Remove one source document from a shipment that is still being prepared.

    The row, the stored bytes and everything extracted from the file go: a clerk
    who filed the wrong invoice needs it gone from the checklist, the workbench
    and the next audit. An append-only :class:`DocumentDeletion` keeps the
    identity of what was removed and by whom, so the shipment file can still
    answer for it later.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=None,
        responses={
            status.HTTP_200_OK: DocumentDeletionSerializer,
            status.HTTP_409_CONFLICT: None,
        },
        tags=["Documents"],
    )
    def delete(self, request, document_id: int):
        document = get_object_or_404(
            Document.objects.select_related("shipment"),
            pk=document_id,
            shipment__in=shipments_for_request(request),
        )
        shipment = document.shipment
        if shipment.clearance_stage not in DELETABLE_STAGES:
            raise EvidenceLocked(
                "This shipment is already at "
                f"\u201c{shipment.get_clearance_stage_display()}\u201d, so its source "
                "documents stay on file. Upload the corrected document instead."
            )

        reason = str((request.data or {}).get("reason", "")).strip()[:500]

        with transaction.atomic():
            deletion = DocumentDeletion.objects.create(
                shipment=shipment,
                document_id=document.pk,
                document_type=document.document_type,
                original_filename=document.original_filename,
                file_hash=document.file_hash,
                uploaded_by=document.uploaded_by,
                uploaded_at=document.uploaded_at,
                deleted_by=request.user,
                reason=reason,
            )
            stored_file = document.file
            document.delete()

        # The record is what survives, so the bytes go last: a storage failure
        # must not leave a file nobody can find through the API.
        if stored_file:
            try:
                stored_file.delete(save=False)
            except OSError:
                logger.warning(
                    "Document %s was deleted but its file %s could not be removed",
                    deletion.document_id,
                    stored_file.name,
                    exc_info=True,
                )

        return Response(DocumentDeletionSerializer(deletion).data)


WEIGHT_UNIT_FIELD = "weight"


def _normalize_unit(field_name: str, unit: str | None) -> str:
    """Upper-case a reviewer-entered unit and refuse units we cannot convert."""
    normalized = str(unit or "").strip().upper()
    if not normalized:
        return ""
    if field_name == WEIGHT_UNIT_FIELD and normalized not in WEIGHT_KG_FACTORS:
        raise ValidationError(
            {
                "unit": (
                    f"{normalized!r} is not a weight unit this engine converts. "
                    f"Use one of: {', '.join(sorted(WEIGHT_KG_FACTORS))}."
                )
            }
        )
    return normalized


class FieldReviewView(APIView):
    """Append a field-review event and immediately refresh shipment compliance."""

    permission_classes = (IsAuthenticated,)
    review_status = VerificationStatus.OVERRIDDEN
    action = "correct"
    requires_mismatch = False

    def get_document(self, request, document_id: int) -> Document:
        return get_object_or_404(
            Document.objects.select_related("shipment").filter(
                shipment__in=shipments_for_request(request)
            ),
            pk=document_id,
        )

    def post(self, request, document_id: int, field_name: str):
        document = self.get_document(request, document_id)
        if self.action == "confirm":
            extraction = document.extraction_runs.order_by("-created_at", "-pk").first()
            field = extraction.fields.get(field_name) if extraction else None
            if not isinstance(field, dict) or field.get("value") is None:
                raise ValidationError(
                    {"field_name": "This field has no extracted value to confirm."}
                )
            verified_value = field["value"]
            reason = ""
            source_page_number = field.get("page_number")
            source_snippet = field.get("source_snippet") or ""
            unit_field = (extraction.fields or {}).get("weight_unit") if extraction else None
            unit = ""
            if field_name == "weight" and isinstance(unit_field, dict):
                unit = str(unit_field.get("value") or "").strip().upper()
        else:
            input_serializer = FieldReviewInputSerializer(data=request.data)
            input_serializer.is_valid(raise_exception=True)
            payload = input_serializer.validated_data
            verified_value = payload["verified_value"]
            reason = payload["reason"]
            unit = _normalize_unit(field_name, payload.get("unit", ""))
            source_page_number = payload.get("source_page_number")
            source_snippet = payload.get("source_snippet", "")

        latest_extraction = document.extraction_runs.order_by("-created_at", "-pk").first()
        extracted_field = (
            latest_extraction.fields.get(field_name) if latest_extraction is not None else None
        )
        if not isinstance(extracted_field, dict):
            extracted_field = {}
        if latest_extraction is None or field_name not in latest_extraction.fields:
            from apps.compliance.rules.base import DOCUMENT_FIELD_MAP

            known_fields = DOCUMENT_FIELD_MAP.get(document.document_type, ())
            if field_name not in known_fields:
                raise NotFound("The requested field is not part of this document type.")

        if self.requires_mismatch and not self._has_current_mismatch(
            document,
            field_name,
        ):
            raise ValidationError(
                {"field_name": "There is no current compliance mismatch for this field."}
            )

        with transaction.atomic():
            Document.objects.select_for_update().only("pk").get(pk=document.pk)
            verification = DocumentFieldVerification.objects.create(
                document=document,
                field_name=field_name,
                status=self.review_status,
                unit=unit,
                extracted_value=extracted_field.get("value"),
                verified_value=verified_value,
                source_page_number=source_page_number,
                source_snippet=source_snippet,
                confidence_score=1,
                actor=request.user,
                reason=reason,
            )
            check_run = run_check_for_shipment(document.shipment)

        return Response(
            {
                "verification": DocumentFieldVerificationSerializer(verification).data,
                "check_run": CheckRunSerializer(check_run).data,
            },
            status=status.HTTP_201_CREATED,
        )

    @staticmethod
    def _has_current_mismatch(document: Document, field_name: str) -> bool:
        check_run = (
            CheckRun.objects.filter(shipment=document.shipment)
            .order_by("-checked_at", "-pk")
            .first()
        )
        if check_run is None:
            return False
        for field_result in check_run.result.get("field_results", []):
            if field_result.get("field_name") != field_name:
                continue
            for failure in field_result.get("failures", []):
                if failure.get("code") == "mismatch" and document.document_type in failure.get(
                    "documents", []
                ):
                    return True
        return False


class ConfirmFieldView(FieldReviewView):
    """Confirm a value exactly as extracted from its source document."""

    review_status = VerificationStatus.CONFIRMED
    action = "confirm"


class CorrectFieldView(FieldReviewView):
    """Record a reviewer correction for an extracted or manual-entry field."""

    action = "correct"


class OverrideDiscrepancyView(FieldReviewView):
    """Resolve one current cross-document mismatch with an audited value."""

    action = "override"
    requires_mismatch = True


class ManualFieldEntryView(APIView):
    """Record a reviewer-entered value for a scanned or unextractable document.

    This is the only way to give the checker a value it could not read itself:
    the event is append-only and audited like any other field review, and the
    shipment's compliance snapshot is refreshed immediately afterwards.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=ManualFieldEntrySerializer,
        responses={status.HTTP_201_CREATED: DocumentFieldVerificationSerializer},
    )
    def post(self, request, document_id: int):
        document = get_object_or_404(
            Document.objects.select_related("shipment").filter(
                shipment__in=shipments_for_request(request)
            ),
            pk=document_id,
        )
        serializer = ManualFieldEntrySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payload = serializer.validated_data
        field_name = payload["field_name"]
        from apps.compliance.rules.base import DOCUMENT_FIELD_MAP

        if field_name not in DOCUMENT_FIELD_MAP.get(document.document_type, ()):
            raise ValidationError(
                {
                    "field_name": (
                        f"{field_name!r} is not a field of a " f"{document.document_type} document."
                    )
                }
            )
        unit = _normalize_unit(field_name, payload.get("unit", ""))

        latest_extraction = document.extraction_runs.order_by("-created_at", "-pk").first()
        extracted_field = (
            latest_extraction.fields.get(field_name) if latest_extraction is not None else None
        )
        if not isinstance(extracted_field, dict):
            extracted_field = {}

        with transaction.atomic():
            Document.objects.select_for_update().only("pk").get(pk=document.pk)
            verification = DocumentFieldVerification.objects.create(
                document=document,
                field_name=field_name,
                status=VerificationStatus.MANUAL,
                unit=unit,
                extracted_value=extracted_field.get("value"),
                verified_value=payload["verified_value"],
                source_page_number=payload.get("source_page_number"),
                source_snippet=payload.get("source_snippet", "") or "Manual reviewer entry.",
                confidence_score=1,
                actor=request.user,
                reason=payload["reason"],
            )
            check_run = run_check_for_shipment(document.shipment)

        return Response(
            {
                "verification": DocumentFieldVerificationSerializer(verification).data,
                "check_run": CheckRunSerializer(check_run).data,
            },
            status=status.HTTP_201_CREATED,
        )
