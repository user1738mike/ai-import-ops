"""Tariff search, shipment valuation, and pre-shipment simulator endpoints."""

from __future__ import annotations

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import ImporterClient
from apps.accounts.services import active_workspace_for_request
from apps.landed_cost.calculators.cet_rates import EAC_CET_DUTY_BANDS
from apps.landed_cost.calculators.hs_lookup import DATASET_PATH, entry_count, search_hs6
from apps.landed_cost.calculators.landed_cost import ValuationError
from apps.landed_cost.models import LandedCostValuation
from apps.landed_cost.serializers import (
    ConvertQuoteInputSerializer,
    LandedCostValuationSerializer,
    TariffResultSerializer,
    ValuationInputSerializer,
)
from apps.landed_cost.services.valuation import (
    QuoteConversionError,
    compute,
    convert_quote,
    save_quote,
    save_shipment_valuation,
)
from apps.shipments.access import shipments_for_request
from apps.shipments.models import Shipment


def _rate_text(rate) -> str | None:
    """Rates travel as four-decimal strings, like the stored valuation lines."""
    return None if rate is None else f"{rate:.4f}"


def _tariff_payload(entries) -> list[dict]:
    return [
        {
            "hs_code": entry.code,
            "description": entry.description,
            "section": entry.section,
            "duty_rate": _rate_text(entry.duty_rate),
            "duty_rate_configured": entry.duty_rate_configured,
            "excise_rate": _rate_text(entry.excise_rate),
        }
        for entry in entries
    ]


class TariffSearchView(APIView):
    """Search the vendored WCO nomenclature and report its configured rates."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        parameters=[
            OpenApiParameter("q", str, OpenApiParameter.QUERY, description="Code or wording"),
            OpenApiParameter("limit", int, OpenApiParameter.QUERY, required=False),
        ],
        responses={status.HTTP_200_OK: TariffResultSerializer(many=True)},
    )
    def get(self, request):
        query = str(request.query_params.get("q", "")).strip()
        if len(query) < 2:
            raise ValidationError(
                {"q": "Enter at least two characters of an HS code or description."}
            )
        try:
            limit = int(request.query_params.get("limit", 25))
        except (TypeError, ValueError) as exc:
            raise ValidationError({"limit": "limit must be a whole number."}) from exc
        limit = max(1, min(limit, 50))

        entries = search_hs6(query, limit=limit)
        return Response(
            {
                "query": query,
                "count": len(entries),
                "results": _tariff_payload(entries),
                "cet_duty_bands": [f"{band * 100:.0f}" for band in EAC_CET_DUTY_BANDS],
                "nomenclature": {
                    "source": "WCO Harmonized System (datasets/harmonized-system)",
                    "dataset": DATASET_PATH.name,
                    "hs6_entries": entry_count(),
                    "rates": (
                        "EAC CET bands and Kenya excise are configuration; "
                        "unconfigured lines report a null rate and need an explicit one."
                    ),
                },
            }
        )


class ShipmentLandedCostView(APIView):
    """Read or replace the single authoritative valuation of a shipment."""

    permission_classes = (IsAuthenticated,)

    def get_shipment(self, request, shipment_id: int) -> Shipment:
        return get_object_or_404(shipments_for_request(request), pk=shipment_id)

    @extend_schema(responses={status.HTTP_200_OK: LandedCostValuationSerializer})
    def get(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        valuation = LandedCostValuation.objects.filter(shipment=shipment).first()
        return Response(
            {
                "shipment_id": shipment.pk,
                "valuation": (LandedCostValuationSerializer(valuation).data if valuation else None),
                "fx_required": valuation is None or valuation.exchange_rate is None,
                "cet_duty_bands": [f"{band * 100:.0f}" for band in EAC_CET_DUTY_BANDS],
            }
        )

    @extend_schema(
        request=ValuationInputSerializer,
        responses={status.HTTP_201_CREATED: LandedCostValuationSerializer},
    )
    def post(self, request, shipment_id: int):
        shipment = self.get_shipment(request, shipment_id)
        serializer = ValuationInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            payload, result = compute(dict(serializer.validated_data))
        except ValuationError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        valuation = save_shipment_valuation(shipment, payload, result, actor=request.user)
        return Response(
            {
                "shipment_id": shipment.pk,
                "valuation": LandedCostValuationSerializer(valuation).data,
                "fx_required": valuation.exchange_rate is None,
                "cet_duty_bands": [f"{band * 100:.0f}" for band in EAC_CET_DUTY_BANDS],
            },
            status=status.HTTP_201_CREATED,
        )


class SimulatorValuationView(APIView):
    """Compute a pre-shipment quote with the same deterministic engine."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=ValuationInputSerializer,
        responses={status.HTTP_201_CREATED: LandedCostValuationSerializer},
    )
    def post(self, request):
        serializer = ValuationInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            payload, result = compute(dict(serializer.validated_data))
        except ValuationError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        quote = save_quote(
            payload,
            result,
            actor=request.user,
            workspace=active_workspace_for_request(request),
        )
        return Response(
            {"valuation": LandedCostValuationSerializer(quote).data},
            status=status.HTTP_201_CREATED,
        )


class SimulatorConvertView(APIView):
    """Create a real shipment from a saved quote."""

    permission_classes = (IsAuthenticated,)

    @extend_schema(
        request=ConvertQuoteInputSerializer,
        responses={status.HTTP_201_CREATED: LandedCostValuationSerializer},
    )
    def post(self, request):
        serializer = ConvertQuoteInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        workspace = active_workspace_for_request(request)
        quotes = LandedCostValuation.objects.filter(created_by=request.user, shipment__isnull=True)
        if workspace is not None:
            quotes = quotes.filter(workspace=workspace)
        quote = quotes.filter(pk=data["quote_id"]).first()
        if quote is None:
            raise NotFound("No quote with this id belongs to you.")

        importer_client = None
        if data.get("importer_client"):
            importer_client = get_object_or_404(
                ImporterClient.objects.all(),
                pk=data["importer_client"],
            )

        try:
            shipment = convert_quote(
                quote,
                importer_name=data["importer_name"],
                transport_mode=data.get("transport_mode", ""),
                importer_client=importer_client,
                actor=request.user,
            )
        except QuoteConversionError as exc:
            raise ValidationError({"quote_id": str(exc)}) from exc

        valuation = LandedCostValuation.objects.get(shipment=shipment)
        return Response(
            {
                "shipment_id": shipment.pk,
                "shipment_reference": shipment.reference,
                "valuation": LandedCostValuationSerializer(valuation).data,
            },
            status=status.HTTP_201_CREATED,
        )
