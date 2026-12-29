"""Standardized extractor contract: raw field values with confidence scores."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from apps.compliance.rules.base import DOCUMENT_FIELD_MAP
from apps.documents.extractors.schema import DOCUMENT_SCHEMAS, schema_for
from apps.documents.schemas import BoundingBox

# Every field any ACD document is expected to carry; LLM payloads outside
# this set (for example a stray "consistent": true) are ignored.
EXPECTED_EXTRACTION_FIELDS = frozenset(
    {field for fields in DOCUMENT_FIELD_MAP.values() for field in fields}
    | {field.name for schema in DOCUMENT_SCHEMAS.values() for field in schema.fields}
)

# Default confidence floor for UI "needs human review" flags. The rule
# engine never reads this; it applies exact rules to whatever was extracted.
REVIEW_CONFIDENCE_THRESHOLD = Decimal("0.9")


@dataclass(frozen=True)
class ExtractedField:
    """One extracted value with review confidence and mandatory audit metadata.

    source_snippet and page_number are mandatory for audit trail. Do not allow
    empty values.
    """

    value: Any
    confidence: float
    source_snippet: str
    page_number: int
    method: str = "regex"
    bounding_box: BoundingBox | None = None

    def __post_init__(self) -> None:
        if not 0.0 <= self.confidence <= 1.0:
            raise ValueError("confidence must be between 0.0 and 1.0")
        if not isinstance(self.source_snippet, str) or not self.source_snippet.strip():
            raise ValueError("source_snippet is required")
        if (
            not isinstance(self.page_number, int)
            or isinstance(self.page_number, bool)
            or self.page_number < 1
        ):
            raise ValueError("page_number must be at least 1")
        if self.method not in {"llm", "regex", "manual"}:
            raise ValueError(f"unknown extraction method: {self.method!r}")


@dataclass(frozen=True)
class UnextractedField:
    """Represent an absent/manual field without inventing source metadata."""

    value: None = None
    confidence: float = 0.0
    source_snippet: None = None
    page_number: None = None
    method: str = "manual"
    bounding_box: None = None


@dataclass
class ExtractionResultDataclass:
    """PDF extraction interface used by the document pipeline."""

    document_type: str
    fields: dict[str, ExtractedField | UnextractedField] = field(default_factory=dict)
    raw_text: str | None = None
    extractor_used: str = "fallback"
    errors: list[str] = field(default_factory=list)
    # Structural fingerprint of the pages and the learned layout (if any)
    # that steered this extraction. The upload pipeline stamps both onto
    # the ExtractionRun and counts the document toward the layout library.
    layout_fingerprint: dict | None = None
    supplier_layout_id: int | None = None
    layout_similarity: Decimal | None = None

    def to_field_values(self) -> dict[str, Any]:
        """Return values only; confidence never gates checker input."""
        return {name: extracted.value for name, extracted in self.fields.items()}

    def needs_review(self, threshold: float = 0.9) -> list[str]:
        return sorted(
            name for name, extracted in self.fields.items() if extracted.confidence < threshold
        )


class BaseExtractor(ABC):
    """PDF-to-dictionary extractor contract."""

    @abstractmethod
    def extract(self, pdf_path: str, document_type: str) -> ExtractionResultDataclass:
        """Extract one PDF without making compliance pass/fail decisions."""


class ExtractorError(ValueError):
    """Raised when extraction cannot produce a standardized dictionary."""


class FieldExtraction(BaseModel):
    """One extracted field: its raw value plus provenance."""

    model_config = ConfigDict(str_strip_whitespace=False)

    value: str = Field(min_length=1)
    confidence: Decimal = Field(ge=0, le=1)
    page_number: int = Field(ge=1, strict=True)
    document_id: str = Field(min_length=1)
    source_snippet: str = Field(min_length=1)
    bounding_box: BoundingBox | None = None

    @field_validator("source_snippet")
    @classmethod
    def source_snippet_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("source_snippet is required")
        return value


class ExtractionResult(BaseModel):
    """Standardized dictionary output for one document."""

    document_key: str = Field(min_length=1)  # ACD document key
    document_id: str = Field(min_length=1)
    fields: dict[str, FieldExtraction | None] = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)

    def to_field_values(self) -> dict[str, str | None]:
        """Plain field -> value mapping, the exact shape the rule engine
        consumes. Confidence, pages, and document IDs are dropped here."""
        return {
            name: extraction.value if extraction is not None else None
            for name, extraction in self.fields.items()
            if extraction is None or extraction.value != ""
        }

    def missing_fields(self, required: tuple[str, ...] | None = None) -> list[str]:
        """Fields absent relative to this document's required extraction schema."""
        if required is None:
            try:
                required = schema_for(self.document_key).required_fields
            except ValueError:
                required = DOCUMENT_FIELD_MAP.get(self.document_key, ())
        return [name for name in required if name not in self.fields or self.fields[name] is None]

    def needs_review(self, threshold: Decimal = REVIEW_CONFIDENCE_THRESHOLD) -> list[str]:
        """Fields whose extraction confidence sits below the review flag."""
        return sorted(
            name
            for name, extraction in self.fields.items()
            if extraction is not None and extraction.confidence < threshold
        )

    def is_complete(self) -> bool:
        """True when every field this document is expected to carry is present."""
        return not self.missing_fields()

    def review_label(self) -> str:
        """UI status: incomplete extraction outranks low-confidence review."""
        if not self.is_complete():
            return "extraction incomplete — manual review required"
        if self.needs_review():
            return "needs human review"
        return "complete"


class Extractor(ABC):
    """Abstract extractor: document pages in, standardized fields out."""

    name: str = "extractor"

    @abstractmethod
    def extract(self, document_key: str, pages: list[str], document_id: str) -> ExtractionResult:
        """Return the standardized dictionary for one document."""
