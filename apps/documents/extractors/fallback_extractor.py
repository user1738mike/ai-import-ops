"""Deterministic regex extraction, used without an API key or on LLM failure."""

from __future__ import annotations

import logging
import re
from decimal import Decimal

from apps.documents.extractors.base import (
    ExtractionResult,
    Extractor,
    FieldExtraction,
)

FALLBACK_CONFIDENCE = Decimal("0.5")
logger = logging.getLogger(__name__)

# Patterns are deliberately label-led: free-form party layouts, scanned text,
# and ambiguous Incoterm locations are left for manual review.
_FIELD_PATTERNS: dict[str, tuple[str, ...]] = {
    "hs_code": (r"\b(?:H\.?\s*S\.?|Tariff)(?:\s*(?:Code|Number|No\.?))?\s*[:#-]?\s*(\d{8,10})\b",),
    "product_name": (
        r"^\s*(?:Product(?:\s+Name)?|Description(?:\s+of\s+Goods)?|Commodity|Goods)"
        r"\s*[:\-]\s*(.+?)\s*$",
    ),
    "quantity": (r"\bQuantity(?:\s+of\s+Goods)?\s*[:\-]\s*([\d,]+(?:\.\d+)?)",),
    "unit_price": (r"\bUnit\s+Price\s*[:\-]\s*([\d,]+(?:\.\d+)?)",),
    "value": (
        r"\b(?:Declared\s+)?(?:Total|Amount|Value)\b" r"[^\r\n\d]{0,24}([$€£]?\s*[\d,]+(?:\.\d+)?)",
    ),
    "weight": (
        r"\b(?:Gross\s+)?Weight\b\s*[:\-]?\s*([\d,]+(?:\.\d+)?)" r"\s*(?:kg|kgs|lbs)?\b",
        r"\b([\d,]+(?:\.\d+)?)\s*(?:kg|kgs|lbs)\b",
    ),
    "currency": (
        r"\bCurrency\s*[:\-]\s*(USD|EUR|GBP|KES)\b",
        r"\b(?:Total|Amount)\b[^\r\n]{0,32}\b(USD|EUR|GBP|KES)\b",
        r"\b(USD|EUR|GBP|KES)\b(?=\s*[\d,.])",
        r"\b(KSh)\b",
        r"([$€£])",
    ),
    "incoterms": (r"\bIncoterms?\s*[:\-]\s*(EXW|FCA|CPT|CIP|DAP|DPU|DDP|FAS|FOB|CFR|CIF)\b",),
    "weight_unit": (
        r"\bWeight\s+Unit\s*[:\-]\s*(KG|LBS)\b",
        r"\b(?:Gross\s+)?Weight\b\s*[:\-]?\s*[\d,]+(?:\.\d+)?\s*(KG|KGS|LBS)\b",
        r"\b[\d,]+(?:\.\d+)?\s*(KG|KGS|LBS)\b",
    ),
    "container_number": (r"\bContainer(?:\s+Number|\s+No\.?)?\s*[:\-]\s*([A-Z]{4}\d{7})\b",),
    "shipper_name": (r"\bShipper(?:\s+Name)?\s*[:\-]\s*(.+?)\s*$",),
    "consignee_name": (r"\bConsignee(?:\s+Name)?\s*[:\-]\s*(.+?)\s*$",),
    "freight_amount": (r"\bFreight(?:\s+Amount)?\s*[:\-]\s*([$€£]?\s*[\d,]+(?:\.\d+)?)",),
    "prepaid_or_collect": (r"\bPrepaid(?:/| or )Collect\s*[:\-]\s*(prepaid|collect)\b",),
    "origin_country": (
        r"\b(?:Country\s+of\s+Origin|Origin)\s*[:\-]\s*([A-Za-z][A-Za-z .'-]{1,40}?)\s*$",
    ),
    "insured_value": (
        r"\b(?:Sum\s+Insured|Insured(?:\s+(?:Value|Amount))?)\b"
        r"[^\r\n\d]{0,24}([$€£]?\s*[\d,]+(?:\.\d+)?)",
    ),
    "idf_number": (r"\bIDF(?:\s*(?:Number|No\.?))?\s*[:\-]\s*([A-Z0-9][A-Z0-9\-/]{5,29})\b",),
    "importer_name": (r"\bImporter(?:\s+Name)?\s*[:\-]\s*(.+?)\s*$",),
    "package_count": (
        r"\b(?:Number\s+of\s+)?(?:Packages|Cartons|Pallets|Pieces)\s*[:\-]\s*([\d,]+)",
    ),
}

_CURRENCY_SYMBOLS = {"$": "USD", "€": "EUR", "£": "GBP", "KSH": "KES"}


class RegexExtractor(Extractor):
    """Label-led regex extraction with conservative, per-field confidence."""

    name = "fallback.regex"

    def extract(self, document_key: str, pages: list[str], document_id: str) -> ExtractionResult:
        fields: dict[str, FieldExtraction | None] = {}
        errors: list[str] = []
        for field_name, patterns in _FIELD_PATTERNS.items():
            for pattern in patterns:
                hit = self._first_match(pattern, pages)
                if hit is None:
                    continue
                value, page_number, snippet = hit
                if page_number < 1:
                    fields[field_name] = None
                    errors.append(f"page_number unknown for {field_name}")
                    break
                if not snippet.strip():
                    logger.warning("field %s discarded: empty source_snippet", field_name)
                    fields[field_name] = None
                    errors.append(f"field {field_name} discarded: empty source_snippet")
                    break
                if field_name == "currency" and value.upper() in _CURRENCY_SYMBOLS:
                    value = _CURRENCY_SYMBOLS[value.upper()]
                elif field_name == "weight_unit":
                    # Canonicalize the spelling; the engine converts the value.
                    value = "KG" if value.upper() in {"KG", "KGS"} else value.upper()
                fields[field_name] = FieldExtraction(
                    value=value,
                    confidence=FALLBACK_CONFIDENCE,
                    page_number=page_number,
                    document_id=document_id,
                    source_snippet=snippet,
                )
                break
        return ExtractionResult(
            document_key=document_key,
            document_id=document_id,
            fields=fields,
            errors=errors,
        )

    @staticmethod
    def _first_match(
        pattern: str,
        pages: list[str],
    ) -> tuple[str, int, str] | None:
        for page_number, text in enumerate(pages, start=1):
            for line in text.splitlines():
                found = re.search(pattern, line, flags=re.IGNORECASE)
                if found:
                    return found.group(1).strip(), page_number, found.group(0).strip()
        return None
