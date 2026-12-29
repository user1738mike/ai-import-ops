"""WCO six-digit harmonized-system lookup over the vendored dataset.

The nomenclature is data (`apps/landed_cost/data/harmonized-system.csv`,
ODC-PDDL); the duty and excise rates are configuration in
`apps/landed_cost/calculators/cet_rates.py`. Search never invents a rate: a
line with no configured CET band returns ``duty_rate: null`` and the API's
clients must ask an operator for it.
"""

from __future__ import annotations

import csv
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from pathlib import Path

from apps.landed_cost.calculators.cet_rates import (
    configured_duty_rate,
    configured_excise_rate,
)

DATASET_PATH = Path(__file__).resolve().parent.parent / "data" / "harmonized-system.csv"


class HsLookupError(ValueError):
    """An HS code that the vendored nomenclature does not contain."""


@dataclass(frozen=True)
class Hs6Entry:
    """One six-digit HS subheading and the rates configured for it."""

    code: str
    description: str
    section: str
    duty_rate: Decimal | None = None
    excise_rate: Decimal | None = None

    @property
    def duty_rate_configured(self) -> bool:
        return self.duty_rate is not None


@lru_cache(maxsize=1)
def _records() -> tuple[dict[str, Hs6Entry], tuple[Hs6Entry, ...]]:
    """Parse the dataset once per process into an index and a search order."""
    if not DATASET_PATH.exists():
        raise HsLookupError(f"the HS dataset is missing: {DATASET_PATH}")

    by_code: dict[str, Hs6Entry] = {}
    with DATASET_PATH.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if str(row.get("level", "")).strip() != "6":
                continue
            code = str(row.get("hscode", "")).strip()
            if len(code) != 6 or not code.isdigit():
                continue
            by_code[code] = Hs6Entry(
                code=code,
                description=str(row.get("description", "")).strip(),
                section=str(row.get("section", "")).strip(),
                duty_rate=configured_duty_rate(code),
                excise_rate=configured_excise_rate(code),
            )

    if not by_code:
        raise HsLookupError(f"the HS dataset is empty: {DATASET_PATH}")
    return by_code, tuple(sorted(by_code.values(), key=lambda entry: entry.code))


def hs6_prefix(hs_code: str) -> str:
    """Return the six-digit WCO chapter heading of an HS code."""
    digits = "".join(character for character in str(hs_code) if character.isdigit())
    if len(digits) < 6:
        raise HsLookupError(f"HS code is shorter than six digits: {hs_code!r}")
    return digits[:6]


@lru_cache(maxsize=1)
def _hierarchy() -> dict[str, tuple[str, str]]:
    """Every level of the dataset: code -> (description, parent code).

    The six-digit subheading alone is too narrow to judge a product description
    against (a laptop is a "portable automatic data processing machine" at the
    subheading but "machinery" at the chapter), so the pre-flight walks the same
    table upward instead of inventing synonyms.
    """
    if not DATASET_PATH.exists():
        raise HsLookupError(f"the HS dataset is missing: {DATASET_PATH}")

    rows: dict[str, tuple[str, str]] = {}
    with DATASET_PATH.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            code = str(row.get("hscode", "")).strip()
            if not code.isdigit():
                continue
            rows[code] = (
                str(row.get("description", "")).strip(),
                str(row.get("parent", "")).strip(),
            )
    if not rows:
        raise HsLookupError(f"the HS dataset is empty: {DATASET_PATH}")
    return rows


def tariff_context(hs_code: str) -> tuple[str, ...]:
    """The descriptions an HS code belongs to: subheading, heading, chapter.

    Returns the six-digit description first and then each ancestor, so a caller
    can test a product description against the narrowest wording that matches.
    An unknown code returns an empty tuple: there is nothing to compare against.
    """
    try:
        code = hs6_prefix(hs_code)
    except HsLookupError:
        return ()
    rows = _hierarchy()
    descriptions: list[str] = []
    seen: set[str] = set()
    current = code
    while current and current not in seen:
        seen.add(current)
        entry = rows.get(current)
        if entry is None:
            break
        description, parent = entry
        if description:
            descriptions.append(description)
        current = parent if parent and parent != "TOTAL" else ""
    return tuple(descriptions)


def entry_count() -> int:
    """How many six-digit subheadings the vendored dataset carries."""
    return len(_records()[1])


def lookup_hs6(hs_code: str) -> Hs6Entry:
    """Resolve an HS code (6 to 10 digits) to its HS6 entry.

    Raises:
        HsLookupError: the code is malformed or absent from the dataset.
    """
    prefix = hs6_prefix(hs_code)
    try:
        return _records()[0][prefix]
    except KeyError as exc:
        raise HsLookupError(f"unknown HS code: {hs_code!r}") from exc


def lookup_hs6_or_none(hs_code: str) -> Hs6Entry | None:
    """Lenient variant used when validating a line before the engine runs."""
    try:
        return lookup_hs6(hs_code)
    except HsLookupError:
        return None


def search_hs6(query: str, limit: int = 25) -> list[Hs6Entry]:
    """Search the nomenclature by code prefix or by description tokens."""
    text = " ".join(str(query or "").split())
    if not text:
        return []
    digits = "".join(character for character in text if character.isdigit())
    tokens = [token for token in text.lower().split() if token]

    by_code, ordered = _records()
    matches: list[Hs6Entry] = []
    if digits and digits == text.replace(" ", ""):
        matches = [entry for entry in ordered if entry.code.startswith(digits)]
    else:
        for entry in ordered:
            description = entry.description.lower()
            if all(token in description for token in tokens):
                matches.append(entry)
    if not matches:
        matches = [by_code[entry.code] for entry in ordered if digits and digits in entry.code]
    return matches[:limit]
