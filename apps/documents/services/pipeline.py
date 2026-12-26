"""Orchestrates PDF text extraction and field extraction."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from django.conf import settings

from apps.documents.extractors.base import (
    BaseExtractor,
    ExtractedField,
    ExtractionResultDataclass,
    Extractor,
    UnextractedField,
)
from apps.documents.extractors.fallback_extractor import RegexExtractor
from apps.documents.extractors.llm_extractor import LlmExtractor
from apps.documents.extractors.pdf_source import PdfTextSource
from apps.documents.extractors.schema import schema_for

logger = logging.getLogger(__name__)


class PdfFallbackExtractor(BaseExtractor):
    """PDF-interface adapter around the deterministic regex extractor."""

    def extract(self, pdf_path: str, document_type: str) -> ExtractionResultDataclass:
        return extract_document(
            pdf_path=pdf_path,
            document_type=document_type,
            extractor=RegexExtractor(),
        )


def extract_document(
    pdf_path: str | Path,
    document_type: str,
    document_id: str | None = None,
    extractor: Extractor | None = None,
    allow_manual_fallback: bool = True,
) -> ExtractionResultDataclass:
    """Extract one PDF with auditable fields; optionally return a manual-entry result if empty."""
    pages = PdfTextSource(pdf_path).pages()
    raw_text = "\n\n".join(pages)
    if not raw_text.strip():
        error = "PDF text extraction failed; may be scanned image"
        if allow_manual_fallback:
            return mark_for_manual_entry(document_type, error)
        return ExtractionResultDataclass(
            document_type=document_type,
            raw_text=None,
            extractor_used="none",
            errors=[error],
        )

    resolved_document_id = document_id or Path(pdf_path).stem or document_type
    fallback = RegexExtractor()
    if extractor is not None:
        result = extractor.extract(document_type, pages, resolved_document_id)
        used_fallback = bool(result.errors) or extractor.name.startswith("fallback")
    elif settings.AI_API_KEY:
        try:
            result = LlmExtractor(
                api_key=settings.AI_API_KEY,
                model=settings.AI_MODEL or None,
                fallback=fallback,
            ).extract(document_type, pages, resolved_document_id)
            used_fallback = bool(result.errors)
        except Exception as exc:
            logger.warning("LLM extraction failed for %s: %s", document_type, exc)
            result = fallback.extract(document_type, pages, resolved_document_id)
            result.errors.insert(0, f"LLM extraction failed; fallback used: {exc}")
            used_fallback = True
    else:
        result = fallback.extract(document_type, pages, resolved_document_id)
        used_fallback = True

    extractor_used = "fallback" if used_fallback else "llm"
    fields: dict[str, ExtractedField | UnextractedField] = {}
    errors = list(result.errors)
    for name, field in result.fields.items():
        if field is None:
            fields[name] = UnextractedField()
            continue
        if (
            not isinstance(field.source_snippet, str)
            or not field.source_snippet.strip()
            or not isinstance(field.page_number, int)
            or isinstance(field.page_number, bool)
            or field.page_number < 1
        ):
            fields[name] = UnextractedField()
            errors.append(f"Field {name} invalidated: missing audit metadata")
            continue
        fields[name] = ExtractedField(
            value=field.value,
            confidence=float(field.confidence),
            source_snippet=field.source_snippet,
            page_number=field.page_number,
            method="regex" if used_fallback else "llm",
            bounding_box=field.bounding_box,
        )

    extracted = ExtractionResultDataclass(
        document_type=document_type,
        fields=fields,
        raw_text=raw_text,
        extractor_used=extractor_used,
        errors=errors,
    )
    has_valid_fields = any(
        field is not None and field.value is not None and str(field.value).strip()
        for field in extracted.fields.values()
    )
    if not has_valid_fields and allow_manual_fallback:
        return mark_for_manual_entry(
            document_type,
            "Automated extraction failed; manual entry required",
        )
    return extracted


def mark_for_manual_entry(
    document_type: str,
    reason: str,
) -> ExtractionResultDataclass:
    """Build a manual-entry result for a document type and explain the automation failure.

    Each schema field is explicitly null so no untraceable value reaches the checker.
    """
    return ExtractionResultDataclass(
        document_type=document_type,
        fields={
            field.name: UnextractedField()
            for field in schema_for(document_type).fields
        },
        extractor_used="manual",
        errors=[reason],
    )


def extract_documents(
    pdf_files: Mapping[str, str | Path],
    document_ids: Mapping[str, str] | None = None,
    extractor: Extractor | None = None,
) -> dict[str, dict[str, Any]]:
    """Extract a document map keyed by canonical document type."""
    extracted: dict[str, dict[str, Any]] = {}
    for document_key, pdf_path in pdf_files.items():
        document_id = (
            document_ids.get(document_key, document_key)
            if document_ids is not None
            else document_key
        )
        result = extract_document(
            pdf_path=pdf_path,
            document_type=document_key,
            document_id=document_id,
            extractor=extractor,
        )
        extracted[document_key] = result.to_field_values()
    return extracted
