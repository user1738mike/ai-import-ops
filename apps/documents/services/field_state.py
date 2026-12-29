"""One reading of a document's current field values.

Two callers need the same answer to "what does this document say right now?": the
cross-document checker, which reconciles one document against another, and the
KRA pre-flight, which validates single-document facts. Both must see reviewer
corrections, not the raw extraction, or a clerk who fixed a container number
would be pre-flighted against the value they replaced.

The rules live here once:

* only an extraction with at least one traceable, non-null field counts as the
  document's current reading (a scanned or rejected run says nothing);
* the newest review event per field wins, with its own value, page and snippet;
* a reviewer who asserts a weight also asserts its unit, so `weight_unit`
  follows the review rather than being inferred;
* a document whose newest extraction is unusable still exposes its field names,
  with null values, because a missing value is a finding.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from apps.documents.models import Document, DocumentFieldVerification, ExtractionRun

USABLE_EXTRACTORS = frozenset({"llm", "fallback", "manual"})


@dataclass(frozen=True)
class DocumentFieldState:
    """The effective field map, values, reviews, and the run they came from."""

    fields: dict[str, dict[str, Any]]
    values: dict[str, object]
    verifications: dict[str, DocumentFieldVerification]
    extraction: ExtractionRun | None
    unextractable: bool

    def value(self, field_name: str) -> object:
        return self.values.get(field_name)

    def page_number(self, field_name: str) -> int | None:
        field = self.fields.get(field_name)
        if not isinstance(field, dict):
            return None
        page = field.get("page_number")
        if isinstance(page, int) and not isinstance(page, bool) and page >= 1:
            return page
        return None


def latest_extraction(document: Document) -> ExtractionRun | None:
    """The newest extraction of any kind, usable or not."""
    return document.extraction_runs.order_by("-created_at", "-pk").first()


def latest_valid_extraction(document: Document) -> ExtractionRun | None:
    """The newest extraction with at least one traceable non-null field.

    Partially populated runs are valid: null fields remain visible as missing
    fields, while invalid non-null fields reject the run.
    """
    for extraction in document.extraction_runs.order_by("-created_at", "-pk"):
        if extraction.extractor_used not in USABLE_EXTRACTORS:
            continue
        fields = extraction.fields
        if not isinstance(fields, dict) or not fields:
            continue

        has_value = False
        valid = True
        for field in fields.values():
            if not isinstance(field, dict):
                if field is not None:
                    valid = False
                    break
                continue
            value = field.get("value")
            if value is None:
                continue
            has_value = True
            source_snippet = field.get("source_snippet")
            page_number = field.get("page_number")
            if (
                not isinstance(source_snippet, str)
                or not source_snippet.strip()
                or not isinstance(page_number, int)
                or isinstance(page_number, bool)
                or page_number < 1
            ):
                valid = False
                break

        if valid and has_value:
            return extraction
    return None


def _latest_verifications(document: Document) -> dict[str, DocumentFieldVerification]:
    """The newest review event per field name."""
    latest: dict[str, DocumentFieldVerification] = {}
    for verification in document.field_verifications.order_by("-created_at", "-pk"):
        latest.setdefault(verification.field_name, verification)
    return latest


def document_field_state(document: Document) -> DocumentFieldState:
    """The document's effective fields, with every reviewer decision applied."""
    extraction = latest_valid_extraction(document)
    newest = extraction or latest_extraction(document)
    fields = dict(newest.fields) if newest is not None else {}
    if extraction is None:
        # An invalid or scanned extraction cannot supply unchecked values.
        fields = {
            name: ({**field, "value": None} if isinstance(field, dict) else None)
            for name, field in fields.items()
        }

    verifications = _latest_verifications(document)
    for field_name, verification in verifications.items():
        field = fields.get(field_name)
        if not isinstance(field, dict):
            field = {}
        field = dict(field)
        field["value"] = verification.verified_value
        field["confidence"] = float(verification.confidence_score or 1)
        field["method"] = "manual_review"
        if verification.source_snippet:
            field["source_snippet"] = verification.source_snippet
        elif not field.get("source_snippet"):
            field["source_snippet"] = "Manual reviewer entry."
        if verification.source_page_number is not None:
            field["page_number"] = verification.source_page_number
        fields[field_name] = field
        if verification.unit and field_name == "weight":
            # The reviewer's unit travels with the weight: the checker normalizes
            # to kilograms instead of guessing the unit.
            unit_field = fields.get("weight_unit")
            if not isinstance(unit_field, dict):
                unit_field = {}
            unit_field = dict(unit_field)
            unit_field["value"] = verification.unit
            unit_field["confidence"] = 1.0
            unit_field["method"] = "manual_review"
            if not unit_field.get("source_snippet"):
                unit_field["source_snippet"] = "Unit asserted by the reviewer."
            if verification.source_page_number is not None and not unit_field.get("page_number"):
                unit_field["page_number"] = verification.source_page_number
            fields["weight_unit"] = unit_field

    values = {
        name: field.get("value") if isinstance(field, dict) else None
        for name, field in fields.items()
    }
    return DocumentFieldState(
        fields=fields,
        values=values,
        verifications=verifications,
        extraction=extraction,
        unextractable=extraction is None,
    )


def has_usable_fields(values: dict[str, object]) -> bool:
    """True when at least one field carries a non-blank value."""
    return any(value is not None and str(value).strip() for value in values.values())
