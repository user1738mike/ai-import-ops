"""Deterministic Decimal landed-cost calculator (Kenya import chain).

Computes CIF value, Import Duty, Excise, IDF, RDL, VAT and clearing fees
from an invoice, a shipment declaration and the transport document count.
Every amount is a Decimal quantized to two places with ROUND_HALF_UP; no
floats, no AI calls, no I/O.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal

from pydantic import BaseModel, Field

from apps.documents.schemas import CommercialInvoice
from apps.landed_cost.calculators.hs_lookup import lookup_hs6
from apps.shipments.schemas import Shipment

# Levy rates. Configuration, not constants of nature: move to a DB-backed
# tariff table before go-live.
IMPORT_DECLARATION_FEE_RATE = Decimal("0.025")
RAILWAY_DEVELOPMENT_LEVY_RATE = Decimal("0.015")
VAT_RATE = Decimal("0.16")

# Incoterms whose invoice total already contains freight and insurance.
TOTAL_INCLUDES_FREIGHT_AND_INSURANCE = frozenset({"CIF", "CIP", "DAP", "DPU", "DDP"})

CENT = Decimal("0.01")


class FeeSchedule(BaseModel):
    """Clearing charges quoted in the invoice currency."""

    agency_fee: Decimal = Field(default=Decimal("250.00"), ge=0)
    per_document_fee: Decimal = Field(default=Decimal("15.00"), ge=0)


class LevyLine(BaseModel):
    """One quantized levy: the base it was charged on, its rate, its amount."""

    name: str
    hs_code: str | None = None
    base: Decimal
    rate: Decimal
    amount: Decimal


class LandedCostBreakdown(BaseModel):
    shipment_reference: str
    incoterm: str
    cif_value: Decimal
    import_duty: Decimal
    excise: Decimal
    idf: Decimal
    rdl: Decimal
    vat: Decimal
    clearing_fees: Decimal
    total: Decimal
    lines: list[LevyLine] = Field(default_factory=list)


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def cif_value_for(invoice: CommercialInvoice, incoterm: str) -> Decimal:
    """Customs value: invoice total for CIF-family terms, otherwise the
    pre-freight subtotal plus freight and insurance. Other charges never
    enter the customs value."""
    if incoterm.upper() in TOTAL_INCLUDES_FREIGHT_AND_INSURANCE:
        return _money(invoice.total)
    return _money(invoice.subtotal + invoice.freight + invoice.insurance)


def calculate_landed_cost(
    invoice: CommercialInvoice,
    shipment: Shipment,
    transport_document_count: int = 0,
    fee_schedule: FeeSchedule | None = None,
) -> LandedCostBreakdown:
    """Return the quantized landed-cost breakdown for one shipment."""
    schedule = fee_schedule or FeeSchedule()
    cif = cif_value_for(invoice, shipment.incoterm)

    duty_lines: list[LevyLine] = []
    duty_total = Decimal("0")
    excise_lines: list[LevyLine] = []
    excise_total = Decimal("0")

    for line in invoice.lines:
        entry = lookup_hs6(line.hs_code)
        share = cif * (line.line_total / invoice.subtotal)
        duty_amount = _money(share * entry.duty_rate)
        duty_total += duty_amount
        duty_lines.append(
            LevyLine(
                name="import_duty",
                hs_code=entry.code,
                base=_money(share),
                rate=entry.duty_rate,
                amount=duty_amount,
            )
        )
        if entry.excise_rate > 0:
            excise_amount = _money((share + duty_amount) * entry.excise_rate)
            excise_total += excise_amount
            excise_lines.append(
                LevyLine(
                    name="excise",
                    hs_code=entry.code,
                    base=_money(share + duty_amount),
                    rate=entry.excise_rate,
                    amount=excise_amount,
                )
            )

    idf = _money(cif * IMPORT_DECLARATION_FEE_RATE)
    rdl = _money(cif * RAILWAY_DEVELOPMENT_LEVY_RATE)
    vat_base = cif + duty_total + excise_total + idf + rdl
    vat = _money(vat_base * VAT_RATE)
    document_count = 2 + transport_document_count  # invoice + packing list.
    fees = _money(schedule.agency_fee + schedule.per_document_fee * document_count)
    total = cif + duty_total + excise_total + idf + rdl + vat + fees

    return LandedCostBreakdown(
        shipment_reference=shipment.shipment_reference,
        incoterm=shipment.incoterm.upper(),
        cif_value=cif,
        import_duty=_money(duty_total),
        excise=_money(excise_total),
        idf=idf,
        rdl=rdl,
        vat=vat,
        clearing_fees=fees,
        total=_money(total),
        lines=duty_lines
        + excise_lines
        + [
            LevyLine(name="idf", base=cif, rate=IMPORT_DECLARATION_FEE_RATE, amount=idf),
            LevyLine(name="rdl", base=cif, rate=RAILWAY_DEVELOPMENT_LEVY_RATE, amount=rdl),
            LevyLine(
                name="vat",
                base=vat_base,
                rate=VAT_RATE,
                amount=vat,
            ),
        ],
    )
