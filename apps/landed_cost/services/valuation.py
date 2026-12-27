"""Compute, persist, and convert landed-cost valuations.

The calculator is pure; this module is the only place that touches the
database, so the same deterministic chain serves a shipment and a quote.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.landed_cost.calculators.landed_cost import (
    ValuationError,
    ValuationRequest,
    ValuationResult,
    calculate_valuation,
)
from apps.landed_cost.models import (
    ClearingChargeLine,
    LandedCostValuation,
    ValuationLine,
)
from apps.shipments.models import Shipment


class QuoteConversionError(ValueError):
    """A quote that cannot become a shipment, and why."""


def compute(validated: dict[str, Any]) -> tuple[ValuationRequest, ValuationResult]:
    """Run the statutory chain over validated request data."""
    request = ValuationRequest(**validated)
    return request, calculate_valuation(request)


def totals_snapshot(result: ValuationResult) -> dict[str, Any]:
    """JSON-safe snapshot of everything that was computed."""
    return result.model_dump(mode="json")


def _write_lines(valuation: LandedCostValuation, result: ValuationResult) -> None:
    ValuationLine.objects.bulk_create(
        [
            ValuationLine(
                valuation=valuation,
                line_number=line.line_number,
                description=line.description,
                quantity=line.quantity,
                unit=line.unit,
                unit_price=line.unit_price,
                hs_code=line.hs_code,
                hs_description=line.hs_description,
                duty_rate=line.duty_rate,
                excise_rate=line.excise_rate,
                line_fob=line.line_fob,
                cif_share=line.cif_share,
                import_duty=line.import_duty,
                excise=line.excise,
                taxes_total=line.taxes_total,
            )
            for line in result.lines
        ]
    )
    ClearingChargeLine.objects.bulk_create(
        [
            ClearingChargeLine(
                valuation=valuation,
                description=charge.description,
                currency=charge.currency,
                amount=charge.amount,
            )
            for charge in result.clearing_charges
        ]
    )


def _apply(
    valuation: LandedCostValuation,
    request: ValuationRequest,
    result: ValuationResult,
) -> LandedCostValuation:
    valuation.currency = request.currency
    valuation.incoterm = request.incoterm
    valuation.freight = Decimal(request.freight)
    valuation.insurance = Decimal(request.insurance)
    valuation.exchange_rate = request.exchange_rate
    valuation.rate_source = request.rate_source.strip()
    valuation.rate_date = request.rate_date
    valuation.totals = totals_snapshot(result)
    valuation.calculated_at = timezone.now()
    valuation.save()
    valuation.lines.all().delete()
    valuation.clearing_charges.all().delete()
    _write_lines(valuation, result)
    return valuation


def save_shipment_valuation(
    shipment: Shipment,
    request: ValuationRequest,
    result: ValuationResult,
    *,
    actor=None,
) -> LandedCostValuation:
    """Replace the shipment's single authoritative valuation."""
    with transaction.atomic():
        Shipment.objects.select_for_update().only("pk").get(pk=shipment.pk)
        valuation, _created = LandedCostValuation.objects.get_or_create(shipment=shipment)
        if valuation.created_by_id is None:
            valuation.created_by = actor
        valuation.workspace = shipment.workspace
        return _apply(valuation, request, result)


def save_quote(
    request: ValuationRequest,
    result: ValuationResult,
    *,
    actor=None,
    workspace=None,
) -> LandedCostValuation:
    """Persist a pre-shipment simulation. Quotes are history; each run is kept."""
    valuation = LandedCostValuation(
        shipment=None,
        workspace=workspace,
        created_by=actor,
    )
    return _apply(valuation, request, result)


def _next_reference() -> str:
    """A unique shipment reference for a converted quote."""
    year = timezone.now().year
    prefix = f"SHP-{year}-"
    sequences = [
        int(reference.removeprefix(prefix))
        for reference in Shipment.objects.filter(reference__startswith=prefix).values_list(
            "reference",
            flat=True,
        )
        if reference.removeprefix(prefix).isdigit()
    ]
    return f"{prefix}{(max(sequences) + 1) if sequences else 1:04d}"


def convert_quote(
    quote: LandedCostValuation,
    *,
    importer_name: str,
    transport_mode: str = "",
    importer_client=None,
    actor=None,
) -> Shipment:
    """Turn a saved quote into a real shipment with its valuation attached."""
    if quote.shipment_id is not None:
        raise QuoteConversionError("This valuation already belongs to a shipment.")
    if quote.converted_shipment_id is not None:
        raise QuoteConversionError("This quote has already been converted to a shipment.")

    with transaction.atomic():
        shipment = Shipment.objects.create(
            reference=_next_reference(),
            importer_name=importer_name,
            workspace=quote.workspace,
            importer_client=importer_client,
            transport_mode=transport_mode or "",
            incoterm=quote.incoterm,
            created_by=actor,
        )
        shipment_valuation = LandedCostValuation.objects.create(
            shipment=shipment,
            workspace=quote.workspace,
            created_by=quote.created_by or actor,
            currency=quote.currency,
            incoterm=quote.incoterm,
            freight=quote.freight,
            insurance=quote.insurance,
            exchange_rate=quote.exchange_rate,
            rate_source=quote.rate_source,
            rate_date=quote.rate_date,
            totals=quote.totals,
            calculated_at=quote.calculated_at,
        )
        ValuationLine.objects.bulk_create(
            [
                ValuationLine(
                    valuation=shipment_valuation,
                    line_number=line.line_number,
                    description=line.description,
                    quantity=line.quantity,
                    unit=line.unit,
                    unit_price=line.unit_price,
                    hs_code=line.hs_code,
                    hs_description=line.hs_description,
                    duty_rate=line.duty_rate,
                    excise_rate=line.excise_rate,
                    line_fob=line.line_fob,
                    cif_share=line.cif_share,
                    import_duty=line.import_duty,
                    excise=line.excise,
                    taxes_total=line.taxes_total,
                )
                for line in quote.lines.all()
            ]
        )
        ClearingChargeLine.objects.bulk_create(
            [
                ClearingChargeLine(
                    valuation=shipment_valuation,
                    description=charge.description,
                    currency=charge.currency,
                    amount=charge.amount,
                )
                for charge in quote.clearing_charges.all()
            ]
        )
        quote.converted_shipment = shipment
        quote.save(update_fields=["converted_shipment"])
    return shipment


__all__ = [
    "QuoteConversionError",
    "ValuationError",
    "compute",
    "convert_quote",
    "save_quote",
    "save_shipment_valuation",
    "totals_snapshot",
]
