"""What to do about one finding — and how sure the rules are allowed to be.

The queue needs a ``recommended_action`` and a ``recommendation_confidence`` for
every exception, and bulk accept acts on those numbers without a clerk reading
the row. So a recommendation may only come from a signal that is *checkable*,
never from a hunch: a container number whose check digit confirms, an HS code
that is the only one with the right number of digits, a currency that is the only
ISO code on the table.

A conflict where both sides look equally well formed has no answer worth acting
on, so it gets none: the drawer then asks the clerk, and bulk accept leaves it
alone. That is the point of the confidence number — it is not decoration, it is
the thing that decides whether a machine is allowed to close the row.

The last resort is not a vote, because findings are reported pairwise: with two
documents there is no majority to take. So when the two values turn out to be the
same text wearing different casing or punctuation — OCR noise, not a disagreement
about facts — the row is reported at 0.75. That sits below the bulk-accept
threshold on purpose: "these might be the same thing" is a clerk's call.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

ACCEPT_SOURCE = "accept_source"

#: Above this, the machinery may close a finding without a human reading it.
BULK_ACCEPT_THRESHOLD = Decimal("0.80")

#: ISO 4217 codes a Kenyan clearing file actually meets.
KNOWN_CURRENCIES: frozenset[str] = frozenset(
    {"AED", "CNY", "EUR", "GBP", "INR", "JPY", "KES", "USD", "ZAR"}
)

#: Incoterms 2020.
KNOWN_INCOTERMS: frozenset[str] = frozenset(
    {"CFR", "CIF", "CIP", "CPT", "DAP", "DDP", "DPU", "EXW", "FCA", "FOB"}
)


def _iso6346_letters() -> dict[str, int]:
    """ISO 6346 letter values: A=10, B=12, ... skipping every multiple of 11."""
    values: dict[str, int] = {}
    value = 10
    for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        while value % 11 == 0:
            value += 1
        values[letter] = value
        value += 1
    return values


_ISO6346_LETTERS: dict[str, int] = _iso6346_letters()

_CONTAINER_PATTERN = re.compile(r"^[A-Za-z]{4}\d{7}$")
# Kenya's ACD wants the full ten-digit tariff line (HS6 plus two national digits),
# so an eight-digit value is a different kind of answer, not a shorter one.
_HS_CODE_PATTERN = re.compile(r"^\d{10}$")
_UNIT_SUFFIX = re.compile(r"[^0-9.,\-]+$")


@dataclass(frozen=True)
class Recommendation:
    """One defensible next action for one exception."""

    kind: str
    document: str
    reason: str
    confidence: Decimal

    def as_payload(self) -> dict[str, object]:
        return {
            "kind": self.kind,
            "document": self.document,
            "reason": self.reason,
            # A string, so the wire never carries a float for a ratio.
            "confidence": format(self.confidence.quantize(Decimal("0.01")), "f"),
        }


def iso6346_check_digit(value: str) -> int | None:
    """The check digit ISO 6346 expects, or None when the shape is wrong."""
    text = value.strip().replace(" ", "").upper()
    if not _CONTAINER_PATTERN.match(text):
        return None
    total = sum(_ISO6346_LETTERS[letter] * (2**index) for index, letter in enumerate(text[:4]))
    for offset, digit in enumerate(text[4:10], start=4):
        total += int(digit) * (2**offset)
    return (total % 11) % 10


def container_number_confirmed(value: str) -> bool:
    """True when the container number's own check digit matches its body."""
    text = value.strip().replace(" ", "").upper()
    expected = iso6346_check_digit(text)
    return expected is not None and expected == int(text[-1])


def _numeric(value: str) -> Decimal | None:
    """Parse a number that may carry a unit suffix (``12 KG``, ``100.00 USD``)."""
    text = _UNIT_SUFFIX.sub("", value.strip()).replace(",", "")
    if not text:
        return None
    try:
        return Decimal(text)
    except InvalidOperation:
        return None


def _unique(candidates: list[str]) -> bool:
    return len(candidates) == 1


def _winner(
    values: dict[str, str],
    valid: Callable[[str], bool],
    *,
    confidence: str | Decimal,
    reason: str,
) -> Recommendation | None:
    """Recommend the single document whose value passes ``valid``.

    Nothing is recommended when zero or several documents pass, because then
    the check has not decided anything.
    """
    passing = [document for document, raw in values.items() if valid(str(raw))]
    if not _unique(passing):
        return None
    document = passing[0]
    return Recommendation(
        kind=ACCEPT_SOURCE,
        document=document,
        reason=reason.format(document=document, value=values[document]),
        confidence=Decimal(str(confidence)),
    )


_NOISE = re.compile(r"[^0-9a-z]+")


def _normalized(raw: str) -> str:
    return _NOISE.sub("", str(raw).strip().lower())


def _equivalent(values: dict[str, str]) -> Recommendation | None:
    """The values are the same text wearing different casing and punctuation.

    The checker compares several fields exactly, so OCR noise (``naIrobi
    retail`` vs ``NAIROBI RETAIL``) is a real finding. It is also the weakest kind
    of finding there is, so the recommendation is reported at 0.75 — shown to the
    clerk, deliberately below the bulk-accept gate, because "these might be the
    same thing" is not the same claim as "this one has a valid check digit".
    """
    if len(values) < 2:
        return None
    normalized = {document: _normalized(raw) for document, raw in values.items()}
    if len(set(normalized.values())) != 1:
        return None
    document = next(iter(values))
    return Recommendation(
        kind=ACCEPT_SOURCE,
        document=document,
        reason=(
            "The values differ only in casing or punctuation "
            f"({values[document]!r}); a clerk should confirm which spelling stands"
        ),
        confidence=Decimal("0.75"),
    )


def recommend(field_name: str, values: dict[str, str]) -> Recommendation | None:
    """The most defensible action for one conflicting field, if there is one."""
    field = (field_name or "").strip().lower()
    if len(values) < 2:
        return None

    if field == "hs_code":
        recommendation = _winner(
            values,
            lambda raw: bool(_HS_CODE_PATTERN.match(str(raw).strip())),
            confidence="0.95",
            reason="Only {document} carries a ten-digit HS code ({value})",
        )
        return recommendation or _equivalent(values)

    if field == "container_number":
        recommendation = _winner(
            values,
            container_number_confirmed,
            confidence="0.97",
            reason=(
                "Only {document}'s container number ({value}) passes its ISO 6346 " "check digit"
            ),
        )
        return recommendation or _equivalent(values)

    if field == "currency":
        recommendation = _winner(
            values,
            lambda raw: str(raw).strip().upper() in KNOWN_CURRENCIES,
            confidence="0.90",
            reason="Only {document} states an ISO 4217 currency ({value})",
        )
        return recommendation or _equivalent(values)

    if field == "incoterm":
        recommendation = _winner(
            values,
            lambda raw: str(raw).strip().upper() in KNOWN_INCOTERMS,
            confidence="0.90",
            reason="Only {document} states an Incoterms 2020 code ({value})",
        )
        return recommendation or _equivalent(values)

    if field in {"quantity", "weight", "value", "freight_amount", "declared_value"}:
        numeric = _winner(
            values,
            lambda raw: _numeric(str(raw)) is not None and _numeric(str(raw)) > 0,
            confidence="0.85",
            reason="Only {document} states a positive number ({value})",
        )
        return numeric or _equivalent(values)

    return _equivalent(values)


def recommend_for_finding(finding: dict[str, object]) -> Recommendation | None:
    """Convenience for the queue: a finding's own field and values."""
    raw_values = finding.get("values")
    if not isinstance(raw_values, dict):
        return None
    values = {
        str(document): str(value) for document, value in raw_values.items() if value is not None
    }
    return recommend(str(finding.get("field_name") or ""), values)
