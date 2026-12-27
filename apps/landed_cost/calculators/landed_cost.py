"""Deterministic Decimal landed-cost engine for Kenya imports.

Statutory chain, in order:

    FOB + freight + insurance            = CIF customs value
    import duty       (%) x CIF share
    excise duty       (%) x (CIF share + duty)
    IDF               2.5% of CIF, minimum KES 5,000
    RDL               2.0% of CIF
    import VAT        16% of (CIF + duty + excise + IDF + RDL)
    clearing lines    explicit, user-entered only
                                         = total landed cost

Every amount is a `Decimal` quantized to two places with `ROUND_HALF_UP`; there
are no floats, no AI calls, and no I/O here.

"Use no estimates" is enforced structurally:

* The KES column exists only when the caller supplies an exchange rate,
  its source, and its date. Without them the result carries `kes=None` and a
  warning — never a guessed rate.
* The IDF floor is a KES rule, so it is applied only when a rate is present.
  When it binds, the KES amount is authoritative and the invoice-currency IDF
  is its equivalent at that rate.
* Duty and excise come from the line or from configured CET rates; nothing is
  defaulted to zero unless the line is explicitly non-excisable.
"""

from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from pydantic import BaseModel, Field, field_validator

from apps.landed_cost.calculators.cet_rates import resolve_duty_rate, resolve_excise_rate
from apps.landed_cost.calculators.hs_lookup import lookup_hs6

# Statutory levy rates (Finance Act 2023 onwards).
IMPORT_DECLARATION_FEE_RATE = Decimal("0.025")
IMPORT_DECLARATION_FEE_MIN_KES = Decimal("5000")
RAILWAY_DEVELOPMENT_LEVY_RATE = Decimal("0.020")
VAT_RATE = Decimal("0.16")

# Incoterms whose invoice total already contains freight and insurance.
TOTAL_INCLUDES_FREIGHT_AND_INSURANCE = frozenset({"CIF", "CIP", "DAP", "DPU", "DDP"})

CENT = Decimal("0.01")
UNIT = Decimal("0.0001")

WARNING_NO_EXCHANGE_RATE = (
    "No exchange rate supplied: statutory duties are shown in the invoice "
    "currency only, and the KES 5,000 IDF minimum cannot be applied."
)
WARNING_IDF_FLOOR = (
    "IDF was raised to the KES 5,000 statutory minimum; the KES amount is "
    "authoritative and the invoice-currency figure is its equivalent."
)


class ValuationError(ValueError):
    """A valuation that cannot be computed deterministically."""


class ValuationLine(BaseModel):
    """One commercial-invoice line, with its statutory rates."""

    description: str = Field(min_length=1, max_length=255)
    quantity: Decimal = Field(gt=0)
    unit: str = Field(default="", max_length=16)
    unit_price: Decimal = Field(ge=0)
    hs_code: str = Field(min_length=6, max_length=10)
    duty_rate: Decimal | None = Field(default=None, ge=0, le=1)
    excise_rate: Decimal | None = Field(default=None, ge=0, le=1)
    non_excisable: bool = False

    @field_validator("hs_code")
    @classmethod
    def _digits(cls, value: str) -> str:
        digits = "".join(character for character in value if character.isdigit())
        if len(digits) < 6 or len(digits) > 10:
            raise ValueError("an HS code must carry 6 to 10 digits")
        return digits


class ClearingCharge(BaseModel):
    """A user-entered clearing or disbursement charge. Never estimated."""

    description: str = Field(min_length=1, max_length=255)
    currency: str = Field(min_length=3, max_length=3)
    amount: Decimal = Field(ge=0)


class ValuationRequest(BaseModel):
    """Everything the engine needs, and nothing it may assume."""

    currency: str = Field(min_length=3, max_length=3)
    incoterm: str = Field(default="", max_length=3)
    freight: Decimal = Field(default=Decimal("0"), ge=0)
    insurance: Decimal = Field(default=Decimal("0"), ge=0)
    exchange_rate: Decimal | None = Field(default=None, gt=0)
    rate_source: str = Field(default="", max_length=120)
    rate_date: date | None = None
    lines: list[ValuationLine] = Field(min_length=1)
    clearing_charges: list[ClearingCharge] = Field(default_factory=list)

    @field_validator("currency", "incoterm")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()

    def validate_fx(self) -> None:
        """A rate without its provenance is not authoritative."""
        if self.exchange_rate is None:
            return
        if not self.rate_source.strip() or self.rate_date is None:
            raise ValuationError(
                "An exchange rate requires its source and date before duties are computed."
            )


class LineResult(BaseModel):
    line_number: int
    description: str
    hs_code: str
    hs_description: str
    quantity: Decimal
    unit: str
    unit_price: Decimal
    line_fob: Decimal
    cif_share: Decimal
    duty_rate: Decimal
    excise_rate: Decimal
    import_duty: Decimal
    excise: Decimal
    taxes_total: Decimal


class ClearingChargeResult(BaseModel):
    description: str
    currency: str
    amount: Decimal


class KesBreakdown(BaseModel):
    """The same chain in Kenya shillings at the supplied CBK/KRA rate."""

    exchange_rate: Decimal
    rate_source: str
    rate_date: date
    cif: Decimal
    import_duty: Decimal
    excise: Decimal
    idf: Decimal
    rdl: Decimal
    vat: Decimal
    clearing_total: Decimal
    total: Decimal
    per_unit: Decimal


class ValuationResult(BaseModel):
    currency: str
    incoterm: str
    fob: Decimal
    freight: Decimal
    insurance: Decimal
    cif: Decimal
    import_duty: Decimal
    excise: Decimal
    idf: Decimal
    rdl: Decimal
    vat: Decimal
    clearing_total: Decimal
    total: Decimal
    per_unit: Decimal
    lines: list[LineResult]
    clearing_charges: list[ClearingChargeResult]
    kes: KesBreakdown | None = None
    idf_floor_applied: bool = False
    warnings: list[str] = Field(default_factory=list)


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def _rate(value: Decimal) -> Decimal:
    return value.quantize(UNIT, rounding=ROUND_HALF_UP)


def cif_value_for(fob: Decimal, freight: Decimal, insurance: Decimal, incoterm: str) -> Decimal:
    """Customs value: the invoice total for CIF-family terms (freight and
    insurance are already inside it), otherwise FOB plus freight and insurance."""
    if str(incoterm).strip().upper() in TOTAL_INCLUDES_FREIGHT_AND_INSURANCE:
        return _money(fob)
    return _money(fob + freight + insurance)


def calculate_valuation(request: ValuationRequest) -> ValuationResult:
    """Run the statutory chain and return quantized invoice and KES figures."""
    request.validate_fx()
    warnings: list[str] = []

    line_results: list[LineResult] = []
    fob_total = Decimal("0")
    resolved: list[tuple[ValuationLine, Decimal, Decimal, Decimal]] = []
    for line in request.lines:
        try:
            entry = lookup_hs6(line.hs_code)
        except ValueError as exc:
            raise ValuationError(str(exc)) from exc
        try:
            duty_rate = resolve_duty_rate(line.hs_code, line.duty_rate)
            excise_rate = resolve_excise_rate(
                line.hs_code,
                line.excise_rate,
                non_excisable=line.non_excisable,
            )
        except ValueError as exc:
            raise ValuationError(str(exc)) from exc
        line_fob = _money(line.quantity * line.unit_price)
        fob_total += line_fob
        resolved.append((line, entry.code, duty_rate, excise_rate))
        line_results.append(
            LineResult(
                line_number=len(line_results) + 1,
                description=line.description,
                hs_code=entry.code,
                hs_description=entry.description,
                quantity=line.quantity,
                unit=line.unit,
                unit_price=line.unit_price,
                line_fob=line_fob,
                cif_share=Decimal("0"),
                duty_rate=duty_rate,
                excise_rate=excise_rate,
                import_duty=Decimal("0"),
                excise=Decimal("0"),
                taxes_total=Decimal("0"),
            )
        )

    cif = cif_value_for(fob_total, request.freight, request.insurance, request.incoterm)
    if cif <= 0:
        raise ValuationError("The CIF customs value must be greater than zero.")

    exchange_rate = request.exchange_rate
    cif_kes = _money(cif * exchange_rate) if exchange_rate is not None else None

    duty_total = Decimal("0")
    excise_total = Decimal("0")
    for result in line_results:
        share = _money(cif * (result.line_fob / fob_total)) if fob_total > 0 else Decimal("0")
        duty = _money(share * result.duty_rate)
        excise = _money((share + duty) * result.excise_rate)
        duty_total += duty
        excise_total += excise
        result.cif_share = share
        result.import_duty = duty
        result.excise = excise
        result.taxes_total = duty + excise

    rdl = _money(cif * RAILWAY_DEVELOPMENT_LEVY_RATE)
    idf_floor_applied = False
    if exchange_rate is None:
        idf = _money(cif * IMPORT_DECLARATION_FEE_RATE)
        warnings.append(WARNING_NO_EXCHANGE_RATE)
    else:
        idf_kes = max(
            _money(cif_kes * IMPORT_DECLARATION_FEE_RATE),
            IMPORT_DECLARATION_FEE_MIN_KES,
        )
        idf_floor_applied = idf_kes > _money(cif_kes * IMPORT_DECLARATION_FEE_RATE)
        idf = _money(idf_kes / exchange_rate)
        if idf_floor_applied:
            warnings.append(WARNING_IDF_FLOOR)

    vat_base = cif + duty_total + excise_total + idf + rdl
    vat = _money(vat_base * VAT_RATE)

    clearing_total = Decimal("0")
    charge_results: list[ClearingChargeResult] = []
    for charge in request.clearing_charges:
        currency = charge.currency.strip().upper()
        if currency != request.currency:
            raise ValuationError(
                f"Clearing charge {charge.description!r} is in {currency}; "
                f"a valuation is computed in a single currency ({request.currency})."
            )
        amount = _money(charge.amount)
        clearing_total += amount
        charge_results.append(
            ClearingChargeResult(
                description=charge.description,
                currency=currency,
                amount=amount,
            )
        )

    total = cif + duty_total + excise_total + idf + rdl + vat + clearing_total
    quantity_total = sum((line.quantity for line in request.lines), Decimal("0"))
    per_unit = _money(total / quantity_total) if quantity_total > 0 else Decimal("0")

    kes: KesBreakdown | None = None
    if exchange_rate is not None and cif_kes is not None:
        duty_kes = _money(duty_total * exchange_rate)
        excise_kes = _money(excise_total * exchange_rate)
        idf_kes = _money(idf * exchange_rate)
        rdl_kes = _money(rdl * exchange_rate)
        vat_kes = _money(vat * exchange_rate)
        clearing_kes = _money(clearing_total * exchange_rate)
        total_kes = cif_kes + duty_kes + excise_kes + idf_kes + rdl_kes + vat_kes + clearing_kes
        kes = KesBreakdown(
            exchange_rate=exchange_rate,
            rate_source=request.rate_source.strip(),
            rate_date=request.rate_date,
            cif=cif_kes,
            import_duty=duty_kes,
            excise=excise_kes,
            idf=idf_kes,
            rdl=rdl_kes,
            vat=vat_kes,
            clearing_total=clearing_kes,
            total=_money(total_kes),
            per_unit=_money(total_kes / quantity_total) if quantity_total > 0 else Decimal("0"),
        )

    return ValuationResult(
        currency=request.currency,
        incoterm=request.incoterm,
        fob=_money(fob_total),
        freight=_money(request.freight),
        insurance=_money(request.insurance),
        cif=cif,
        import_duty=_money(duty_total),
        excise=_money(excise_total),
        idf=idf,
        rdl=rdl,
        vat=vat,
        clearing_total=_money(clearing_total),
        total=_money(total),
        per_unit=per_unit,
        lines=line_results,
        clearing_charges=charge_results,
        kes=kes,
        idf_floor_applied=idf_floor_applied,
        warnings=warnings,
    )
