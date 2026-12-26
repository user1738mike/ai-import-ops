"""Pure comparison of expected extraction values and traceable actual fields."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from apps.documents.extractors.base import ExtractionResult, ExtractionResultDataclass


@dataclass(frozen=True)
class FieldFailure:
    """One expected field that differs or lacks complete audit metadata."""

    field_name: str
    expected: Any
    actual: Any
    reason: str


@dataclass(frozen=True)
class ValidationReport:
    """Aggregate expected-versus-actual extraction validation results."""

    total_fields: int
    passed_fields: int
    failed_fields: int
    failures: list[FieldFailure]
    missing_snippets: list[str]
    missing_pages: list[str]


def compare_extraction(
    expected: dict[str, Any],
    actual: ExtractionResult | ExtractionResultDataclass,
) -> ValidationReport:
    """Compare expected values with one extraction result without external I/O.

    Expected values are compared exactly; non-null expected values also require
    a non-empty source snippet and a positive 1-based page number.
    """
    failures: list[FieldFailure] = []
    missing_snippets: list[str] = []
    missing_pages: list[str] = []

    for field_name, expected_value in expected.items():
        extracted = actual.fields.get(field_name)
        actual_value = extracted.value if extracted is not None else None
        reasons: list[str] = []

        if expected_value is not None:
            source_snippet = extracted.source_snippet if extracted is not None else None
            page_number = extracted.page_number if extracted is not None else None
            if not isinstance(source_snippet, str) or not source_snippet.strip():
                missing_snippets.append(field_name)
                reasons.append("missing source_snippet")
            if not isinstance(page_number, int) or isinstance(page_number, bool) or page_number < 1:
                missing_pages.append(field_name)
                reasons.append("missing page_number")

            if extracted is None or actual_value is None:
                reasons.append("field not extracted")
            elif actual_value != expected_value:
                reasons.append("value mismatch")
        elif actual_value is not None:
            reasons.append("unexpected extracted value")

        if reasons:
            failures.append(
                FieldFailure(
                    field_name=field_name,
                    expected=expected_value,
                    actual=actual_value,
                    reason="; ".join(reasons),
                )
            )

    total_fields = len(expected)
    failed_fields = len(failures)
    return ValidationReport(
        total_fields=total_fields,
        passed_fields=total_fields - failed_fields,
        failed_fields=failed_fields,
        failures=failures,
        missing_snippets=missing_snippets,
        missing_pages=missing_pages,
    )
