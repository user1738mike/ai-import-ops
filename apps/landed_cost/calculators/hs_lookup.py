"""Six-digit WCO HS taxonomy lookup with Kenya-relevant duty rates.

Deterministic static data: an entry maps an HS6 code to its WCO description
and the duty/excise rate fractions applied by the landed-cost calculator.
Rates are configuration, not law: swap the table for the tariff dataset when
it arrives. Unknown codes raise instead of guessing.
"""

from __future__ import annotations

from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class Hs6Entry(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    code: str = Field(pattern=r"^\d{6}$")
    description: str = Field(min_length=1)
    duty_rate: Decimal = Field(ge=0, le=1)
    excise_rate: Decimal = Field(ge=0, le=1, default=Decimal("0"))


HS6_ENTRIES: dict[str, Hs6Entry] = {
    entry.code: entry
    for entry in [
        Hs6Entry(
            code="853710",
            description="Boards, panels, consoles for electric control",
            duty_rate=Decimal("0.25"),
        ),
        Hs6Entry(
            code="850760",
            description="Lithium-ion accumulators (batteries)",
            duty_rate=Decimal("0.25"),
        ),
        Hs6Entry(
            code="847130",
            description="Automatic data-processing machines, portable",
            duty_rate=Decimal("0"),
        ),
        Hs6Entry(
            code="870323",
            description="Motor cars, spark-ignition, 1500-3000cc",
            duty_rate=Decimal("0.25"),
            excise_rate=Decimal("0.20"),
        ),
        Hs6Entry(
            code="940540",
            description="Electric luminaires and lighting fittings",
            duty_rate=Decimal("0.25"),
        ),
    ]
}


def hs6_prefix(hs_code: str) -> str:
    """Return the six-digit WCO chapter heading of an HS code."""
    digits = "".join(ch for ch in hs_code if ch.isdigit())
    if len(digits) < 6:
        raise ValueError(f"HS code is shorter than six digits: {hs_code!r}")
    return digits[:6]


def lookup_hs6(hs_code: str) -> Hs6Entry:
    """Resolve an HS code (6 or 10 digit) to its HS6 entry."""
    prefix = hs6_prefix(hs_code)
    try:
        return HS6_ENTRIES[prefix]
    except KeyError as exc:
        raise ValueError(f"unknown HS code: {hs_code!r}") from exc
