"""Weight parsing and Decimal kilogram normalization.

Every cross-document weight comparison happens in kilograms. Conversions use
exact factors (one international pound is 0.45359237 kg by definition) and
Decimal arithmetic only, so no float rounding can turn a real discrepancy into
a pass or vice versa.

A weight is only comparable when the document states an explicit unit. A bare
"100" is ambiguous (100 kg or 100 lb?) and is reported as a missing unit rather
than guessed.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from typing import Any

KILOGRAM_UNIT = "KG"

# Exact conversion factors to kilograms.
WEIGHT_KG_FACTORS: dict[str, Decimal] = {
    "KG": Decimal("1"),
    "KGS": Decimal("1"),
    "KILOGRAM": Decimal("1"),
    "KILOGRAMS": Decimal("1"),
    "LB": Decimal("0.45359237"),
    "LBS": Decimal("0.45359237"),
    "POUND": Decimal("0.45359237"),
    "POUNDS": Decimal("0.45359237"),
    "MT": Decimal("1000"),
    "T": Decimal("1000"),
    "TON": Decimal("1000"),
    "TONS": Decimal("1000"),
    "TONNE": Decimal("1000"),
    "TONNES": Decimal("1000"),
    "G": Decimal("0.001"),
    "GM": Decimal("0.001"),
    "GR": Decimal("0.001"),
    "GRAM": Decimal("0.001"),
    "GRAMS": Decimal("0.001"),
}

# One gram of slack absorbs conversion rounding in the last decimal place. It
# cannot hide a real discrepancy: 100 KG against 100 LB differs by ~54.64 kg.
WEIGHT_KG_TOLERANCE = Decimal("0.001")

_WEIGHT_PATTERN = re.compile(
    r"^\s*(?P<number>-?\d[\d,\s]*(?:\.\d+)?)\s*(?P<unit>[A-Za-z.]*)\s*$",
)


class WeightNormalizationError(ValueError):
    """Base class for weights that cannot be compared in kilograms."""


class MissingWeightUnitError(WeightNormalizationError):
    """The document states a weight without a usable, explicit unit."""


class UnparseableWeightError(WeightNormalizationError):
    """The document states a weight that is not a number."""


def _split_weight(raw: Any) -> tuple[Decimal, str | None]:
    """Return the numeric magnitude and any unit spelled inside the value."""
    if isinstance(raw, Decimal):
        return raw, None
    if isinstance(raw, int | float) and not isinstance(raw, bool):
        return Decimal(str(raw)), None

    text = str(raw).strip()
    match = _WEIGHT_PATTERN.match(text)
    if match is None:
        raise UnparseableWeightError(f"weight {raw!r} is not a number")
    number_text = match.group("number").replace(",", "").replace(" ", "")
    try:
        number = Decimal(number_text)
    except InvalidOperation as exc:
        raise UnparseableWeightError(f"weight {raw!r} is not a number") from exc
    unit = match.group("unit").strip().strip(".").upper() or None
    return number, unit


def weight_unit_for(fields: Mapping[str, Any], field_name: str = "weight") -> str | None:
    """Explicit unit for a document's weight: the unit field first, then the value."""
    declared = fields.get("weight_unit")
    if declared is not None and str(declared).strip():
        return str(declared).strip().strip(".").upper()
    raw = fields.get(field_name)
    if raw is None or str(raw).strip() == "":
        return None
    try:
        _number, embedded = _split_weight(raw)
    except UnparseableWeightError:
        return None
    return embedded


def normalize_weight_kg(raw: Any, unit: Any = None) -> Decimal:
    """Convert a declared weight to Decimal kilograms.

    Raises:
        MissingWeightUnitError: no explicit unit, or a unit outside the table.
        UnparseableWeightError: the magnitude is not a number.
    """
    number, embedded_unit = _split_weight(raw)
    declared_unit = str(unit).strip().strip(".").upper() if unit is not None else ""
    resolved_unit = declared_unit or embedded_unit
    if not resolved_unit:
        raise MissingWeightUnitError(f"weight {raw!r} states no unit")
    factor = WEIGHT_KG_FACTORS.get(resolved_unit)
    if factor is None:
        raise MissingWeightUnitError(f"weight unit {resolved_unit!r} is not understood")
    return number * factor


def document_weight_kg(fields: Mapping[str, Any], field_name: str = "weight") -> Decimal:
    """Normalize one document's declared weight to kilograms."""
    return normalize_weight_kg(fields.get(field_name), fields.get("weight_unit"))


def weights_match(left_kg: Decimal, right_kg: Decimal) -> bool:
    """True when two kilogram values agree within the rounding tolerance."""
    return abs(left_kg - right_kg) <= WEIGHT_KG_TOLERANCE


def format_kg(value: Decimal) -> str:
    """Stable, human-readable kilogram value for findings and audit trails."""
    normalized = value.normalize()
    as_text = format(normalized, "f")
    if "." in as_text:
        as_text = as_text.rstrip("0").rstrip(".")
    return f"{as_text} KG"
