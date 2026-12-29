"""Supplier layout fingerprints: the shape of a document, not its values.

A layout is learned from the *structure* of a supplier's documents — the
headings they print and the words their letterhead opens with — never from
the values those documents carry (amounts, dates and references change on
every shipment; the headings do not). The fingerprint is therefore built
from raw page text before any extraction runs, which is what lets the
pipeline check for a known layout before it spends a generic LLM prompt.

Similarity is Jaccard over the anchor set. It is deliberately plain: every
number a clerk might be shown (a layout's confidence is the mean similarity
of the samples counted against its prototype) can be recomputed from the
stored anchors with no hidden state.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping
from decimal import Decimal

# A layout only steers extraction once this many documents from the supplier
# have been seen with the same structure — the same five-decision gate the
# reconciliation copilot uses before it trusts a pattern. Below it, samples
# still accumulate on the row; they just do not act yet.
MIN_LEARNED_SAMPLES = 5

# Anchors must be at least this similar (Jaccard) for two documents to count
# as the same layout, and for a stored layout to be offered to the extractor.
LAYOUT_MATCH_THRESHOLD = Decimal("0.85")

# Field names that identify the supplier who issued the document, in the
# order they should be preferred. `shipper_name` is the field the schemas
# carry for invoices and transport documents; the others are accepted for
# documents whose extractor uses a plainer label.
SUPPLIER_FIELD_CANDIDATES = (
    "shipper_name",
    "supplier_name",
    "exporter_name",
    "carrier_name",
)

_WORD = re.compile(r"[a-z]+")
_NON_WORD = re.compile(r"[^a-z0-9 ]+")


def _normalise(text: str) -> str:
    return " ".join(_NON_WORD.sub(" ", text.lower()).split())


def _label_anchor(line: str) -> str | None:
    """The heading a line prints, or None when the line is a value, not a label."""
    label = line.split(":", 1)[0] if ":" in line else line
    normalised = _normalise(label)
    words = normalised.split()
    if not (1 <= len(words) <= 6) or len(normalised) < 3 or len(normalised) > 48:
        return None
    # A heading carries at least one real word; a bare amount or reference
    # ("1250", "inv 2026 001") is data and changes on every document.
    if not any(word.isalpha() and len(word) >= 3 for word in words):
        return None
    return normalised


def layout_fingerprint(pages: list[str]) -> dict:
    """Structural fingerprint of one document's pages.

    Anchors are the normalised headings printed anywhere in the document,
    plus `header:<word>` tokens from the first lines of the first page (the
    letterhead), which is what tells two suppliers' otherwise similar
    templates apart.
    """
    anchors: set[str] = set()
    for page in pages:
        for line in page.splitlines():
            anchor = _label_anchor(line)
            if anchor is not None:
                anchors.add(anchor)
    header_lines = [line for line in pages[0].splitlines() if line.strip()][:4] if pages else []
    for line in header_lines:
        for word in _WORD.findall(line.lower()):
            if len(word) >= 4:
                anchors.add(f"header:{word}")
    ordered = sorted(anchors)
    return {"anchors": ordered, "anchor_count": len(ordered)}


def fingerprint_hash(fingerprint: Mapping) -> str:
    """Stable identity of one anchor set, for dedupe constraints."""
    anchors = fingerprint.get("anchors") or []
    return hashlib.sha256("\n".join(anchors).encode()).hexdigest()


def layout_similarity(first: Mapping, second: Mapping) -> Decimal:
    """Jaccard similarity of two fingerprints' anchor sets, 0..1 at 4dp."""
    left = set(first.get("anchors") or [])
    right = set(second.get("anchors") or [])
    if not left or not right:
        return Decimal("0")
    similarity = Decimal(len(left & right)) / Decimal(len(left | right))
    return similarity.quantize(Decimal("0.0001"))


def supplier_key(supplier_name: str) -> str:
    """The normalised identity a layout is learned under."""
    return " ".join(supplier_name.lower().split())


def supplier_name_for(document_type: str, values: Mapping[str, object]) -> str | None:
    """The issuing supplier named by an extraction, or None when unstated.

    Learning is keyed by supplier, so a document that does not name one
    cannot teach the library anything. Returning None (rather than guessing
    from filename or letterhead words) keeps layouts attributable.
    """
    for field_name in SUPPLIER_FIELD_CANDIDATES:
        value = values.get(field_name)
        if value is None:
            continue
        text = str(value).strip()
        if text:
            return text
    return None
