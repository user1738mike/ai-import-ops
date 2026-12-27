"""EAC CET duty bands and Kenya excise configuration.

The vendored WCO dataset supplies nomenclature, never rates. Rates are
configuration here, and the policy is "use no estimates":

* Duty must be one of the four EAC CET bands (0%, 10%, 25%, 35%). A line with
  no configured duty rate must state one explicitly; the engine never assumes
  a band.
* Excise defaults to 0% only when the line is explicitly marked
  non-excisable, either by configuration here or by the caller. Otherwise the
  line must state its excise rate.
"""

from __future__ import annotations

from decimal import Decimal, InvalidOperation

DUTY_BAND_NONE = Decimal("0")
DUTY_BAND_RAW_MATERIALS = Decimal("0.10")
DUTY_BAND_INTERMEDIATE = Decimal("0.25")
DUTY_BAND_FINISHED = Decimal("0.35")

EAC_CET_DUTY_BANDS: tuple[Decimal, ...] = (
    DUTY_BAND_NONE,
    DUTY_BAND_RAW_MATERIALS,
    DUTY_BAND_INTERMEDIATE,
    DUTY_BAND_FINISHED,
)

# Lines whose CET band has been confirmed against the EAC CET schedule. Every
# other line is unconfigured on purpose: an operator must enter the band.
CONFIGURED_DUTY_RATES: dict[str, Decimal] = {
    "847130": DUTY_BAND_NONE,  # Portable automatic data-processing machines
    "853710": DUTY_BAND_INTERMEDIATE,  # Boards, panels, consoles for control
    "850760": DUTY_BAND_INTERMEDIATE,  # Lithium-ion accumulators
    "870323": DUTY_BAND_INTERMEDIATE,  # Motor cars, 1500-3000cc
    "940540": DUTY_BAND_INTERMEDIATE,  # Electric luminaires
}

# Excise-charged lines. A code absent from this table is not asserted to be
# non-excisable; the caller must say so.
CONFIGURED_EXCISE_RATES: dict[str, Decimal] = {
    "870323": Decimal("0.20"),  # Motor cars, 1500-3000cc (Kenya Excise Duty Act)
}


class TariffRateError(ValueError):
    """A valuation line whose statutory rate cannot be established."""


def hs6_of(hs_code: str) -> str:
    """The six-digit heading of a longer national code."""
    digits = "".join(character for character in str(hs_code) if character.isdigit())
    return digits[:6]


def configured_duty_rate(hs_code: str) -> Decimal | None:
    """The confirmed CET band for this line, or ``None`` when unconfigured."""
    return CONFIGURED_DUTY_RATES.get(hs6_of(hs_code))


def configured_excise_rate(hs_code: str) -> Decimal | None:
    """The confirmed excise rate for this line, or ``None`` when unconfigured."""
    return CONFIGURED_EXCISE_RATES.get(hs6_of(hs_code))


def is_cet_band(rate: Decimal) -> bool:
    return rate in EAC_CET_DUTY_BANDS


def resolve_duty_rate(hs_code: str, supplied: Decimal | None) -> Decimal:
    """The duty rate for one line: explicit first, configured second.

    Raises:
        TariffRateError: the line states no usable rate and none is configured,
            or the stated rate is outside the EAC CET bands.
    """
    if supplied is not None:
        rate = _as_decimal(supplied, "duty_rate", hs_code)
        if not is_cet_band(rate):
            bands = ", ".join(f"{band * 100:.0f}%" for band in EAC_CET_DUTY_BANDS)
            raise TariffRateError(
                f"duty_rate {rate} on HS {hs_code} is not an EAC CET band ({bands})"
            )
        return rate
    configured = configured_duty_rate(hs_code)
    if configured is None:
        bands = ", ".join(f"{band * 100:.0f}%" for band in EAC_CET_DUTY_BANDS)
        raise TariffRateError(
            f"HS {hs_code} has no configured CET duty rate; enter one of {bands} explicitly"
        )
    return configured


def resolve_excise_rate(
    hs_code: str,
    supplied: Decimal | None,
    *,
    non_excisable: bool = False,
) -> Decimal:
    """The excise rate for one line.

    A line is excise-free only when it is explicitly marked non-excisable, by
    the caller or by configuration. Silence is never read as zero.

    Raises:
        TariffRateError: nothing establishes the rate.
    """
    if supplied is not None:
        rate = _as_decimal(supplied, "excise_rate", hs_code)
        if rate < 0 or rate > 1:
            raise TariffRateError(f"excise_rate {rate} on HS {hs_code} must be between 0 and 1")
        return rate
    configured = configured_excise_rate(hs_code)
    if configured is not None:
        return configured
    if non_excisable:
        return Decimal("0")
    raise TariffRateError(
        f"HS {hs_code} is not configured as excisable or non-excisable; "
        "enter an excise_rate or mark the line non_excisable"
    )


def _as_decimal(value: object, field: str, hs_code: str) -> Decimal:
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise TariffRateError(f"{field} {value!r} on HS {hs_code} is not a number") from exc
