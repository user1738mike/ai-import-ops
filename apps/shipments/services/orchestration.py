"""Coordinate extraction snapshots, deterministic checking, and audit persistence."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, replace

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction

from apps.compliance.rules.registry import current_version, get_ruleset
from apps.compliance.services.checker import run_check
from apps.documents.models import Document, DocumentFieldVerification, ExtractionRun
from apps.shipments.models import CheckRun, Shipment


def run_check_for_shipment(
    shipment: Shipment,
    rules_version: str | None = None,
) -> CheckRun:
    """Select valid extractions, run the checker, and persist its complete audit result.

    A document with no valid extraction is omitted from checker inputs and recorded
    separately, while all selected documents remain linked to the persisted run.
    """
    ruleset = get_ruleset(rules_version or current_version())
    required_document_types = tuple(
        dict.fromkeys(document_type for rule in ruleset.rules for document_type in rule.required_in)
    )
    shipment_documents = Document.objects.filter(shipment=shipment)

    selected_documents = []
    seen_types: set[str] = set()
    for document in shipment_documents.order_by(
        "document_type",
        "-uploaded_at",
        "-pk",
    ):
        if (
            document.document_type in required_document_types
            and document.document_type not in seen_types
        ):
            selected_documents.append(document)
            seen_types.add(document.document_type)

    document_values: dict[str, dict] = {}
    input_document_ids: dict[str, str] = {}
    field_snapshots: dict[str, dict] = {}
    extraction_run_ids: dict[str, int] = {}
    field_verification_ids: dict[str, dict[str, int]] = {}
    unextractable_documents: list[str] = []
    processed_types: set[str] = set()
    for document in selected_documents:
        if document.document_type in processed_types:
            raise ValueError(f"multiple documents selected for type {document.document_type!r}")
        processed_types.add(document.document_type)
        extraction = _latest_valid_run(document)
        latest_extraction = (
            extraction or document.extraction_runs.order_by("-created_at", "-pk").first()
        )
        fields = dict(latest_extraction.fields) if latest_extraction is not None else {}
        if extraction is None:
            # An invalid or scanned extraction cannot supply unchecked values.
            fields = {
                name: ({**field, "value": None} if isinstance(field, dict) else None)
                for name, field in fields.items()
            }

        latest_verifications: dict[str, DocumentFieldVerification] = {}
        for verification in document.field_verifications.order_by("-created_at", "-pk"):
            latest_verifications.setdefault(verification.field_name, verification)
        field_verification_ids[document.document_type] = {
            name: verification.pk for name, verification in latest_verifications.items()
        }

        for field_name, verification in latest_verifications.items():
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
                # The reviewer's unit travels with the weight: the checker
                # normalizes to kilograms instead of guessing the unit.
                unit_field = fields.get("weight_unit")
                if not isinstance(unit_field, dict):
                    unit_field = {}
                unit_field = dict(unit_field)
                unit_field["value"] = verification.unit
                unit_field["confidence"] = 1.0
                unit_field["method"] = "manual_review"
                if not unit_field.get("source_snippet"):
                    unit_field["source_snippet"] = "Unit asserted by the reviewer."
                if verification.source_page_number is not None and not unit_field.get(
                    "page_number"
                ):
                    unit_field["page_number"] = verification.source_page_number
                fields["weight_unit"] = unit_field

        field_snapshots[document.document_type] = fields
        document_values[document.document_type] = {
            name: field.get("value") if isinstance(field, dict) else None
            for name, field in fields.items()
        }
        has_usable_fields = any(
            value is not None and str(value).strip()
            for value in document_values[document.document_type].values()
        )
        if has_usable_fields:
            input_document_ids[document.document_type] = str(document.pk)
            if extraction is not None:
                extraction_run_ids[document.document_type] = extraction.pk
        else:
            document_values.pop(document.document_type, None)
            unextractable_documents.append(document.document_type)

    check_result = run_check(
        documents=document_values,
        ruleset=ruleset,
        rules_version=ruleset.version,
        document_ids=input_document_ids,
    )
    check_result = replace(
        check_result,
        passed=check_result.passed and not unextractable_documents,
        unextractable_documents=unextractable_documents,
        extraction_run_ids=extraction_run_ids,
    )
    result_snapshot = json.loads(json.dumps(asdict(check_result), cls=DjangoJSONEncoder))
    values_snapshot = json.loads(json.dumps(field_snapshots, cls=DjangoJSONEncoder))
    unextractable_document_ids = {
        document.document_type: document.pk
        for document in selected_documents
        if document.document_type in unextractable_documents
    }
    document_set_hash = _hash_document_set(
        required_document_types,
        extraction_run_ids,
        unextractable_document_ids,
        field_verification_ids,
    )

    with transaction.atomic():
        Shipment.objects.select_for_update().only("pk").get(pk=shipment.pk)
        existing_check = CheckRun.objects.filter(
            shipment=shipment,
            rules_version=check_result.rules_version,
            document_set_hash=document_set_hash,
        ).first()
        if existing_check is not None:
            return existing_check
        check_run = CheckRun.objects.create(
            shipment=shipment,
            rules_version=check_result.rules_version,
            document_set_hash=document_set_hash,
            checked_at=check_result.checked_at,
            passed=check_result.passed,
            extracted_values=values_snapshot,
            result=result_snapshot,
        )
        check_run.documents.set(selected_documents)
    return check_run


def _hash_document_set(
    required_document_types: tuple[str, ...],
    extraction_run_ids: dict[str, int],
    unextractable_document_ids: dict[str, int],
    field_verification_ids: dict[str, dict[str, int]] | None = None,
) -> str:
    """Hash extraction, review events, and uploads with no usable field values."""
    field_verification_ids = field_verification_ids or {}
    inputs = {
        document_type: {
            "extraction_run_id": extraction_run_ids.get(document_type),
            "unextractable_document_id": unextractable_document_ids.get(document_type),
            "field_verification_ids": field_verification_ids.get(document_type, {}),
        }
        for document_type in required_document_types
    }
    canonical = json.dumps(inputs, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _latest_valid_run(document: Document) -> ExtractionRun | None:
    """Return the newest extraction with at least one traceable non-null field.

    Partially populated runs are valid: null fields remain visible to the
    checker as missing fields, while invalid non-null fields reject the run.
    """
    for extraction in document.extraction_runs.order_by("-created_at", "-pk"):
        if extraction.extractor_used not in {"llm", "fallback", "manual"}:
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
