"""Document extractors: standardized field dictionaries with provenance."""

from apps.documents.extractors.base import (
    REVIEW_CONFIDENCE_THRESHOLD,
    BaseExtractor,
    ExtractedField,
    ExtractionResultDataclass,
    ExtractionResult,
    Extractor,
    ExtractorError,
    FieldExtraction,
    UnextractedField,
)
from apps.documents.extractors.fallback_extractor import RegexExtractor
from apps.documents.extractors.llm_extractor import (
    DEFAULT_PROMPT,
    MALFORMED_JSON_FALLBACK_ERROR,
    build_prompt,
    LlmExtractor,
)
from apps.documents.extractors.schema import (
    DOCUMENT_SCHEMAS,
    DocumentFieldSchema,
    FieldSchema,
    schema_for,
    validate_rule_schema_alignment,
)

__all__ = [
    "DEFAULT_PROMPT",
    "MALFORMED_JSON_FALLBACK_ERROR",
    "build_prompt",
    "ExtractionResult",
    "ExtractedField",
    "ExtractionResultDataclass",
    "BaseExtractor",
    "Extractor",
    "ExtractorError",
    "FieldExtraction",
    "UnextractedField",
    "LlmExtractor",
    "RegexExtractor",
    "DOCUMENT_SCHEMAS",
    "DocumentFieldSchema",
    "FieldSchema",
    "REVIEW_CONFIDENCE_THRESHOLD",
    "schema_for",
    "validate_rule_schema_alignment",
]
