"""Regex helpers that attribute every captured value to its page."""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation

from apps.documents.extractors.errors import ExtractionError


class PageTexts:
    """A document's pages, searched with page attribution."""

    def __init__(self, pages: list[str]) -> None:
        self.pages = pages

    def find(self, pattern: str, field_name: str) -> tuple[str, int]:
        """First match of a single capture group, with its 1-based page."""
        for page_number, text in enumerate(self.pages, start=1):
            match = re.search(pattern, text)
            if match:
                return match.group(1), page_number
        raise ExtractionError(f"could not find field {field_name!r} in the document")

    def find_all(self, pattern: str, field_name: str) -> list[tuple[tuple[str, ...], int]]:
        """Every match's capture groups, in document order, with pages."""
        results: list[tuple[tuple[str, ...], int]] = []
        for page_number, text in enumerate(self.pages, start=1):
            for match in re.finditer(pattern, text):
                results.append((match.groups(), page_number))
        if not results:
            raise ExtractionError(f"could not find any {field_name!r} rows")
        return results


def decimal_field(raw: str, field_name: str, page: int, document_id: str) -> Decimal:
    """Parse a money/weight quantity, rejecting unparseable text."""
    cleaned = raw.replace(",", "").strip()
    try:
        return Decimal(cleaned)
    except InvalidOperation as exc:
        raise ExtractionError(
            f"document {document_id} page {page}: field {field_name!r} " f"is not a number: {raw!r}"
        ) from exc
