"""LLM extractor: Claude/OpenAI call returning parsed fields, with fallback.

The prompt asks for extraction only. It never states rules, tolerances, or
comparisons: those live in the deterministic rule engine, and a unit test
asserts the prompt stays free of comparison vocabulary.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from decimal import Decimal

from pydantic import ValidationError as PydanticValidationError

from apps.documents.extractors.base import (
    EXPECTED_EXTRACTION_FIELDS,
    ExtractionResult,
    Extractor,
    ExtractorError,
    FieldExtraction,
)
from apps.documents.extractors.schema import schema_for
from apps.documents.schemas import BoundingBox

logger = logging.getLogger(__name__)

MALFORMED_JSON_FALLBACK_ERROR = (
    "LLM returned malformed JSON; fallback used."
)
_FIELD_ALIASES = {
    "incoterm": "incoterms",
    "prepaid_collect": "prepaid_or_collect",
}

DEFAULT_PROMPT = (
    "You are extracting structured fields from a {document_type} for Kenyan "
    "customs compliance. Return ONLY a JSON object with these fields:\n"
    "{schema_fields}\n\n"
    "Rules:\n"
    "- If a field is not present in the document, return null for that field.\n"
    "- Do not guess or infer values that are not explicitly written.\n"
    "- For each field, include a confidence between 0 and 1.\n"
    "- For each field, include 'source_snippet' (the exact text from the document) "
    "and 'page_number' (the 1-based page number where the text appears). "
    "If you cannot find the exact text, return null for the field — do NOT return "
    "a value without its source snippet and page number.\n"
    "- Do not evaluate whether values are correct or whether documents agree.\n"
    "- Do not return any text outside the JSON object."
)

# Vocabulary that must never appear in an extraction prompt: comparison
# semantics and pass/fail decisions belong to the deterministic rule engine.
FORBIDDEN_PROMPT_TERMS = (
    "compare",
    "comparison",
    "match",
    "mismatch",
    "tolerance",
    "consistent",
    "consistency",
    "acceptable",
    "pass",
    "fail",
    "verdict",
    "decide",
)


def build_prompt(document_type: str) -> str:
    """Build a document-specific extraction-only prompt."""
    schema = schema_for(document_type)
    schema_fields = ", ".join(
        f"{field.name} ({field.field_type})"
        for field in schema.fields
    )
    return DEFAULT_PROMPT.format(
        document_type=document_type,
        schema_fields=schema_fields,
    )


class LlmExtractor(Extractor):
    """Calls a provider API, or falls back to a deterministic extractor."""

    name = "llm"

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        provider: str = "anthropic",
        transport: Callable[[str], str] | None = None,
        fallback: Extractor | None = None,
        prompt: str = DEFAULT_PROMPT,
    ) -> None:
        if fallback is None:
            from apps.documents.extractors.fallback_extractor import RegexExtractor

            fallback = RegexExtractor()
        self.api_key = api_key
        self.model = model
        self.provider = provider
        self.transport = transport
        self.fallback: Extractor = fallback
        self.prompt = prompt
        lowered = self.prompt.lower()
        for term in FORBIDDEN_PROMPT_TERMS:
            if term in lowered:
                raise ValueError(
                    f"extraction prompt must not contain comparison vocabulary: {term!r}"
                )

    def extract(self, document_key: str, pages: list[str], document_id: str) -> ExtractionResult:
        prompt = build_prompt(document_key) if self.prompt == DEFAULT_PROMPT else self.prompt
        try:
            raw = self._call(self._marked_pages(pages), prompt)
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                raise ValueError("LLM payload is not a JSON object")
            fields, field_errors, invalid_metadata_fields = self._parse_payload(
                payload,
                document_id,
            )
        except json.JSONDecodeError as exc:
            logger.warning(
                "LLM returned malformed JSON for %s: %s",
                document_key,
                exc,
            )
            fallback_result = self.fallback.extract(document_key, pages, document_id)
            fallback_result.errors = [
                MALFORMED_JSON_FALLBACK_ERROR,
                *fallback_result.errors,
            ]
            return fallback_result
        except Exception as exc:
            logger.warning("LLM extraction failed for %s: %s", document_key, exc)
            fallback_result = self.fallback.extract(document_key, pages, document_id)
            fallback_result.errors = [
                f"LLM extraction failed; fallback used: {exc}",
                *fallback_result.errors,
            ]
            return fallback_result
        result = ExtractionResult(
            document_key=document_key,
            document_id=document_id,
            fields=fields,
            errors=field_errors,
        )
        # Well-formed JSON with missing expected fields is also an
        # extraction failure: run the deterministic fallback when one is
        # wired; otherwise keep the partial result so the UI marks the
        # document incomplete for manual review.
        if result.missing_fields():
            logger.warning(
                "LLM extraction for %s omitted expected fields: %s",
                document_key,
                ", ".join(result.missing_fields()),
            )
            fallback_result = self.fallback.extract(document_key, pages, document_id)
            for field_name, parsed_field in fields.items():
                if parsed_field is None and field_name not in invalid_metadata_fields:
                    fallback_result.fields.setdefault(field_name, None)
            for field_name in invalid_metadata_fields:
                fallback_result.fields[field_name] = None
            fallback_result.errors = [
                "LLM extraction incomplete; fallback used.",
                *field_errors,
                *fallback_result.errors,
            ]
            return fallback_result
        return result

    def _marked_pages(self, pages: list[str]) -> str:
        return "\n\n".join(
            f"--- page {number} ---\n{text}" for number, text in enumerate(pages, start=1)
        )

    def _parse_payload(
        self,
        payload: dict,
        document_id: str,
    ) -> tuple[dict[str, FieldExtraction | None], list[str], set[str]]:
        fields: dict[str, FieldExtraction | None] = {}
        errors: list[str] = []
        invalid_metadata_fields: set[str] = set()
        for raw_name, entry in payload.items():
            name = _FIELD_ALIASES.get(str(raw_name), str(raw_name))
            if name not in EXPECTED_EXTRACTION_FIELDS:
                # Payload keys outside the ACD field map (for example a
                # stray "consistent" flag) are ignored, never stored and
                # never handed to the rule engine.
                continue
            if entry is None:
                fields[name] = None
                continue
            if not isinstance(entry, dict):
                fields[name] = None
                invalid_metadata_fields.add(name)
                errors.append(
                    f"Field {name} discarded: missing source_snippet or page_number"
                )
                continue

            raw_value = entry.get("value")
            if raw_value is None or str(raw_value).strip() == "":
                fields[name] = None
                continue

            source_snippet = entry.get("source_snippet")
            page_number = entry.get("page_number")
            if (
                not isinstance(source_snippet, str)
                or not source_snippet.strip()
                or not isinstance(page_number, int)
                or isinstance(page_number, bool)
                or page_number < 1
            ):
                fields[name] = None
                invalid_metadata_fields.add(name)
                errors.append(
                    f"Field {name} discarded: missing source_snippet or page_number"
                )
                continue

            value = str(raw_value).strip()
            confidence = Decimal(str(entry.get("confidence", 1)))
            if confidence < 0 or confidence > 1:
                raise ValueError(
                    f"confidence for field {name!r} must be between 0 and 1"
                )
            bounding_box = None
            if entry.get("bounding_box") is not None:
                try:
                    bounding_box = BoundingBox.model_validate(entry["bounding_box"])
                except PydanticValidationError as exc:
                    errors.append(f"Field {name} bounding box discarded: {exc}")
            fields[name] = FieldExtraction(
                value=value,
                confidence=confidence,
                page_number=page_number,
                document_id=document_id,
                source_snippet=source_snippet,
                bounding_box=bounding_box,
            )
        return fields, errors, invalid_metadata_fields

    def _call(self, marked_text: str, prompt: str) -> str:
        if self.transport is not None:
            return self.transport(f"{prompt}\n\n{marked_text}")
        if not self.api_key:
            raise ExtractorError("no API key configured for LLM extraction")
        if self.provider == "anthropic":
            return self._call_anthropic(marked_text, prompt)
        if self.provider == "openai":
            return self._call_openai(marked_text, prompt)
        raise ExtractorError(f"unsupported provider: {self.provider!r}")

    def _call_anthropic(self, marked_text: str, prompt: str) -> str:
        try:
            from anthropic import Anthropic
        except ImportError as exc:
            raise ExtractorError("anthropic SDK not installed") from exc
        client = Anthropic(api_key=self.api_key)
        response = client.messages.create(
            model=self.model or "claude-sonnet-4-5",
            max_tokens=1024,
            messages=[{"role": "user", "content": f"{prompt}\n\n{marked_text}"}],
        )
        return "".join(block.text for block in response.content)

    def _call_openai(self, marked_text: str, prompt: str) -> str:
        try:
            from openai import OpenAI
        except ImportError as exc:
            raise ExtractorError("openai SDK not installed") from exc
        client = OpenAI(api_key=self.api_key)
        response = client.chat.completions.create(
            model=self.model or "gpt-4o-mini",
            messages=[{"role": "user", "content": f"{prompt}\n\n{marked_text}"}],
        )
        return response.choices[0].message.content or ""
