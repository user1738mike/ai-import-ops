"""Tenant-scoped compliance status, checklist, and discrepancy endpoints."""

from decimal import Decimal

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.compliance.discrepancies import is_resolvable, iter_findings
from apps.compliance.serializers import (
    ComplianceStatusSerializer,
    DiscrepancyResolutionSerializer,
    DiscrepancyResolveInputSerializer,
    PatternFlagInputSerializer,
    PatternFlagSerializer,
)
from apps.compliance.services.copilot import (
    PatternError,
    recommend_for_finding,
    record_pattern_flag,
)
from apps.compliance.services.resolution import (
    NoRecommendation,
    NotResolvable,
    ResolutionError,
    UnknownFinding,
    resolve_discrepancy,
)
from apps.compliance.services.status import discrepancy_payload, shipment_status_payload
from apps.shipments.access import shipments_for_request
from apps.shipments.models import CheckRun, Shipment
from apps.shipments.serializers import CheckRunSerializer
from apps.shipments.services.orchestration import run_check_for_shipment


def _latest_check_run(shipment: Shipment) -> CheckRun | None:
    return (
        CheckRun.objects.filter(shipment=shipment, stale=False)
        .order_by("-checked_at", "-pk")
        .first()
    )


def _finding_for(shipment: Shipment, finding_key: str) -> tuple[dict, CheckRun]:
    """The finding with this key in the shipment's newest check, or a 404."""
    check_run = _latest_check_run(shipment)
    if check_run is None:
        raise NotFound("Run a compliance check before asking about a finding.")
    finding = next(
        (
            candidate
            for candidate in iter_findings(check_run.result)
            if candidate["finding_key"] == finding_key
        ),
        None,
    )
    if finding is None:
        raise NotFound(
            "No finding with this key exists in the shipment's latest check. "
            "Re-run the check and try again."
        )
    return finding, check_run


class ShipmentComplianceView(APIView):
    """Read current checklist/readiness or refresh it from reviewed field values."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(responses={status.HTTP_200_OK: ComplianceStatusSerializer})
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        return Response(
            ComplianceStatusSerializer(
                shipment_status_payload(shipment, _latest_check_run(shipment))
            ).data
        )

    @extend_schema(
        request=None,
        responses={status.HTTP_201_CREATED: ComplianceStatusSerializer},
    )
    def post(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        check_run = run_check_for_shipment(shipment)
        return Response(
            ComplianceStatusSerializer(shipment_status_payload(shipment, check_run)).data,
            status=status.HTTP_201_CREATED,
        )


class ShipmentDiscrepancyListView(APIView):
    """List every finding of the latest check with its key and resolution state."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict})
    def get(self, request, shipment_id: int):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        check_run = _latest_check_run(shipment)
        discrepancies = discrepancy_payload(shipment, check_run)
        return Response(
            {
                "shipment_id": shipment.pk,
                "check_run_id": check_run.pk if check_run else None,
                "discrepancies": discrepancies,
                "unresolved_count": sum(1 for item in discrepancies if item["unresolved"]),
            }
        )


class ShipmentDiscrepancyResolveView(APIView):
    """Append an audited resolution for one finding and refresh the check."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=DiscrepancyResolveInputSerializer,
        responses={status.HTTP_201_CREATED: DiscrepancyResolutionSerializer},
    )
    def post(self, request, shipment_id: int, finding_key: str):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        input_serializer = DiscrepancyResolveInputSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        payload = input_serializer.validated_data

        try:
            resolution, check_run = resolve_discrepancy(
                shipment,
                finding_key,
                action=payload["resolution_action"],
                reason=payload["reason"],
                actor=request.user,
            )
        except UnknownFinding as exc:
            raise NotFound(str(exc)) from exc
        except NotResolvable as exc:
            raise ValidationError({"finding_key": str(exc)}) from exc
        except NoRecommendation as exc:
            raise ValidationError({"accept": str(exc)}) from exc
        except ResolutionError as exc:
            raise ValidationError({"resolution_action": str(exc)}) from exc

        return Response(
            {
                "resolution": DiscrepancyResolutionSerializer(resolution).data,
                "check_run": CheckRunSerializer(check_run).data,
                "status": ComplianceStatusSerializer(
                    shipment_status_payload(shipment, check_run)
                ).data,
            },
            status=status.HTTP_201_CREATED,
        )


class ShipmentDiscrepancyRecommendationView(APIView):
    """What the copilot would accept for one finding, and why.

    A null recommendation is not an error: it is the honest answer when the
    library has not seen this pair often enough, and the caller falls back to
    asking the clerk.
    """

    permission_classes = (IsAuthenticated,)

    @extend_schema(responses={status.HTTP_200_OK: dict})
    def get(self, request, shipment_id: int, finding_key: str):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        finding, _check_run = _finding_for(shipment, finding_key)
        if not is_resolvable(finding["code"]) or len(finding["documents"]) != 2:
            raise ValidationError(
                {
                    "finding_key": (
                        "This finding is repaired rather than decided, so there is no "
                        "source to recommend."
                    )
                }
            )
        return Response(recommend_for_finding(shipment, finding).as_payload(finding))


class ShipmentDiscrepancyFlagPatternView(APIView):
    """Record the clerk's disagreement and teach the pattern library."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=PatternFlagInputSerializer,
        responses={status.HTTP_201_CREATED: dict},
    )
    def post(self, request, shipment_id: int, finding_key: str):
        shipment = get_object_or_404(shipments_for_request(request), pk=shipment_id)
        finding, _check_run = _finding_for(shipment, finding_key)
        input_serializer = PatternFlagInputSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        payload = input_serializer.validated_data

        if not is_resolvable(finding["code"]) or len(finding["documents"]) != 2:
            raise ValidationError(
                {
                    "finding_key": (
                        "A pattern is a claim about which of two documents is right; "
                        "this finding is repaired instead."
                    )
                }
            )

        recommendation = recommend_for_finding(shipment, finding)
        try:
            flag, entry = record_pattern_flag(
                shipment,
                finding,
                correct_document_type=payload["correct_document_type"],
                note=payload["note"],
                actor=request.user,
                recommendation=recommendation,
            )
        except PatternError as exc:
            raise ValidationError({"correct_document_type": str(exc)}) from exc

        return Response(
            {
                "flag": PatternFlagSerializer(flag).data,
                "pattern_entry": {
                    "id": entry.pk,
                    "importer_name": entry.importer_name,
                    "supplier_name": entry.supplier_name,
                    "hs_code": entry.hs_code,
                    "field_name": entry.field_name,
                    "document_type": entry.document_type,
                    "usually_correct_document_type": entry.usually_correct_document_type,
                    "sample_count": entry.sample_count,
                    "disagreement_count": entry.disagreement_count,
                    "confidence": format(entry.confidence.quantize(Decimal("0.01")), "f"),
                    "last_seen_at": entry.last_seen_at,
                },
                "recommendation": recommend_for_finding(shipment, finding).as_payload(finding),
            },
            status=status.HTTP_201_CREATED,
        )
