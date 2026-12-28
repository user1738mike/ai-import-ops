"""Which of the nine canonical document types is this PDF?

Two passes, cheapest first. The deterministic pass scores keywords in the file
name and the first pages of extracted text; it always runs, so a mailbox works
on a deploy with no AI provider at all. The model pass reuses the extraction
prompt scaffolding from ``apps.documents.extractors.llm_extractor`` — the same
provider plumbing, the same page markers — and only asks one question: which of
the nine types is this, and how sure is it.

Nothing here invents a type. A PDF with no signal comes back unclassified, with
no confidence, and the clerk classifies it by hand.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from apps.documents.extractors.errors import ExtractionError
from apps.documents.extractors.llm_extractor import LlmExtractor
from apps.documents.extractors.pdf_source import PdfTextSource
from apps.documents.services.pipeline import llm_kwargs
from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES

logger = logging.getLogger(__name__)

# Strong signals name the document outright; weak ones merely suggest it. The
# weights feed the confidence, so a filename that says "packing list" plus a
# repeated header in the text lands above 0.8 while one stray mention does not.
STRONG = 2.0
WEAK = 1.0

KEYWORDS: Mapping[str, tuple[tuple[str, float], ...]] = {
    "commercial_invoice": (
        (r"\bcommercial\s+invoice\b", STRONG),
        (r"\binvoice\s+(?:no|number|date)\b", WEAK),
        (r"\bunit\s+price\b", WEAK),
        (r"\bincoterms?\b", WEAK),
        (r"\bhs\s*code\b", WEAK),
    ),
    "packing_list": (
        (r"\bpacking\s+list\b", STRONG),
        (r"\bpackages?\b", WEAK),
        (r"\bgross\s+weight\b", WEAK),
        (r"\bcartons?\b", WEAK),
    ),
    "bill_of_lading": (
        (r"\bbill\s+of\s+lading\b", STRONG),
        (r"\b(?:b/l|bl)\s*(?:no|number|#)\b", STRONG),
        (r"\bport\s+of\s+loading\b", WEAK),
        (r"\bvessel\b", WEAK),
        (r"\bcontainer\s+(?:no|number)\b", WEAK),
    ),
    "airway_bill": (
        (r"\bair\s*way\s*bill\b", STRONG),
        (r"\b(?:awb|mawb|hawb)\b", STRONG),
        (r"\bairport\s+of\s+departure\b", WEAK),
        (r"\bflight\s+(?:no|number)\b", WEAK),
    ),
    "export_declaration": (
        (r"\bexport\s+declaration\b", STRONG),
        (r"\bcustoms?\s+declaration\b", STRONG),
        (r"\bexporter\b", WEAK),
        (r"\bdeclaration\s+(?:no|number)\b", WEAK),
    ),
    "certificate_of_origin": (
        (r"\bcertificate\s+of\s+origin\b", STRONG),
        (r"\bcountry\s+of\s+origin\b", WEAK),
        (r"\bchamber\s+of\s+commerce\b", WEAK),
    ),
    "insurance_certificate": (
        (r"\binsurance\s+certificate\b", STRONG),
        (r"\bcertificate\s+of\s+insurance\b", STRONG),
        (r"\binsured\s+(?:value|amount)\b", WEAK),
        (r"\bpolicy\s+(?:no|number)\b", WEAK),
    ),
    "idf_permit": (
        (r"\bimport\s+declaration\s+form\b", STRONG),
        (r"\bidf\b", STRONG),
        (r"\bpermit\s+(?:no|number)\b", WEAK),
        (r"\bkra\s+pin\b", WEAK),
    ),
    "freight_invoice": (
        (r"\bfreight\s+invoice\b", STRONG),
        (r"\bfreight\s+(?:charges|amount)\b", WEAK),
        (r"\bocean\s+freight\b", WEAK),
        (r"\b(?:baf|thc|doc\s+fee)\b", WEAK),
    ),
}

FILENAME_HINTS: Mapping[str, tuple[str, ...]] = {
    "commercial_invoice": ("invoice", "inv"),
    "packing_list": ("packing", "packlist", "pl"),
    "bill_of_lading": ("bill_of_lading", "bl", "bol", "lading"),
    "airway_bill": ("awb", "airway", "air_way"),
    "export_declaration": ("export_declaration", "declaration", "customs"),
    "certificate_of_origin": ("origin", "coo", "certificate_of_origin"),
    "insurance_certificate": ("insurance", "cover"),
    "idf_permit": ("idf", "permit"),
    "freight_invoice": ("freight", "ff_invoice"),
}

# An extraction prompt must not carry comparison vocabulary; a classification
# prompt is held to the same bar so the two cannot drift into judging documents.
CLASSIFY_PROMPT = (
    "You are classifying a trade document for Kenyan customs clearance. "
    "Return ONLY a JSON object with two keys:\n"
    '- "document_type": one of {types}\n'
    '- "confidence": a number between 0 and 1 for how certain the type is\n'
    "Use only what the document itself states. If the document is not one of "
    "these types, return an empty document_type and a confidence of 0. "
    "Do not return any text outside the JSON object."
).format(types=", ".join(CANONICAL_DOCUMENT_TYPES))


@dataclass(frozen=True)
class Classification:
    """A verdict, with the reason a clerk can check."""

    document_type: str
    confidence: float | None
    reason: str
    method: str  # "heuristic" | "model" | "none"

    @property
    def is_confident(self) -> bool:
        return self.confidence is not None and self.confidence >= 0.8


def _normalise(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower())


def score_text(text: str, filename: str = "") -> dict[str, float]:
    """Keyword strength per canonical type over the file name and body text."""
    haystack = f"{_normalise(filename)} {_normalise(text)}"
    scores: dict[str, float] = {}
    for document_type, patterns in KEYWORDS.items():
        total = 0.0
        for pattern, weight in patterns:
            if re.search(pattern, haystack):
                total += weight
        if document_type in FILENAME_HINTS and any(
            hint in _normalise(filename) for hint in FILENAME_HINTS[document_type]
        ):
            total += WEAK
        if total:
            scores[document_type] = total
    return scores


def confidence_from_scores(scores: Mapping[str, float]) -> tuple[str, float] | None:
    """Turn keyword strength into (type, confidence), or None when silent."""
    if not scores:
        return None
    ranked = sorted(
        scores.items(),
        key=lambda item: (-item[1], CANONICAL_DOCUMENT_TYPES.index(item[0])),
    )
    document_type, best = ranked[0]
    runner_up = ranked[1][1] if len(ranked) > 1 else 0.0
    # One strong hit sits at 0.75 (amber, worth a glance); a strong hit with
    # corroboration clears 0.8, which is where a draft shipment may be opened
    # without a clerk having chosen the type.
    confidence = 0.45 + 0.15 * best - 0.10 * runner_up
    return document_type, round(max(0.30, min(0.95, confidence)), 3)


def classify_text(text: str, filename: str = "") -> Classification:
    """Deterministic classification of already-extracted text."""
    verdict = confidence_from_scores(score_text(text, filename))
    if verdict is None:
        return Classification("", None, "No document type is named on its pages.", "none")
    document_type, confidence = verdict
    return Classification(
        document_type,
        confidence,
        f"Pages name a {document_type.replace('_', ' ')}; scored {confidence:.2f}.",
        "heuristic",
    )


def _model_classification(pages: list[str]) -> Classification | None:
    """Ask the configured provider. None when unconfigured or unusable."""
    kwargs = llm_kwargs()
    if kwargs is None:
        return None
    try:
        extractor = LlmExtractor(prompt=CLASSIFY_PROMPT, **kwargs)
        raw = extractor.complete(extractor.mark_pages(pages), CLASSIFY_PROMPT)
        payload = json.loads(raw.strip().strip("`").removeprefix("json").strip())
    except Exception as exc:  # provider down, malformed JSON, bad credentials
        logger.warning("Inbox classification fell back to keywords: %s", exc)
        return None
    document_type = str(payload.get("document_type") or "").strip().lower()
    if document_type not in CANONICAL_DOCUMENT_TYPES:
        return None
    try:
        confidence = round(max(0.0, min(1.0, float(payload.get("confidence", 0)))), 3)
    except (TypeError, ValueError):
        return None
    return Classification(
        document_type,
        confidence,
        f"The model read the pages as a {document_type.replace('_', ' ')}.",
        "model",
    )


def classify_path(path: str | Path, filename: str = "") -> Classification:
    """Classify one PDF, tolerating unreadable files."""
    try:
        pages = PdfTextSource(path).pages()
    except ExtractionError as exc:
        logger.warning("Inbox classification could not read %s: %s", path, exc)
        pages = []
    text = "\n".join(pages)
    model = _model_classification(pages) if pages else None
    if model is not None:
        return model
    return classify_text(text, filename)
