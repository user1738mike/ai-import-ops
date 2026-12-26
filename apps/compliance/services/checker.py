"""Deterministic compliance-check service."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from apps.compliance.rules.acd_v1 import ACD_V1_RULE_SET
from apps.compliance.rules.audit import (
    CheckResult,
    FailureDetail,
    FieldResult,
)
from apps.compliance.rules.base import (
    FindingCode,
    RuleSet,
)

DOCUMENT_ALIASES = {
    "invoice": "commercial_invoice",
    "airway_bill": "draft_bl",
    "bill_of_lading": "draft_bl",
    "packing_list": "export_declaration",
}


def _normalize(value: Any) -> str:
    return " ".join(str(value).split()).upper()


def _parse_number(value: Any) -> Decimal | None:
    try:
        return Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return None


def _canonical_documents(documents: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    canonical: dict[str, dict[str, Any]] = {}
    for document_key, fields in documents.items():
        canonical_key = DOCUMENT_ALIASES.get(document_key, document_key)
        canonical.setdefault(canonical_key, {}).update(fields)
    return canonical


def _hash_fields(fields: dict[str, Any]) -> str:
    canonical = json.dumps(fields, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _values_equal(
    comparison: str,
    left: Any,
    right: Any,
    tolerance: Decimal | None = None,
) -> bool:
    if comparison == "normalized" or comparison == "normalized_upper":
        return _normalize(left) == _normalize(right)
    if comparison == "exact":
        if str(left).strip() == str(right).strip():
            return True
        if str(left).strip().isdigit() and str(right).strip().isdigit():
            return str(left).strip() == str(right).strip()
        return False
    if comparison == "numeric_exact" or comparison == "numeric_tolerance":
        left_number = _parse_number(left)
        right_number = _parse_number(right)
        if left_number is None or right_number is None:
            return False
        if comparison == "numeric_exact":
            return left_number == right_number
        allowed = tolerance if tolerance is not None else Decimal("0")
        return abs(left_number - right_number) <= allowed
    return str(left).strip() == str(right).strip()


def run_check(
    documents: dict[str, dict[str, Any]],
    ruleset: RuleSet | None = None,
    *,
    checked_at: datetime | None = None,
    document_ids: dict[str, str] | None = None,
    rules_version: str | None = None,
) -> CheckResult:
    """Run immutable rules directly over extracted document dictionaries."""
    if not isinstance(documents, dict):
        raise TypeError("documents must be a dictionary keyed by document type")

    for document_key, fields in documents.items():
        if not isinstance(document_key, str) or not isinstance(fields, dict):
            raise TypeError("documents must contain document-name -> field dictionary entries")

    ruleset = ruleset or ACD_V1_RULE_SET
    if rules_version is not None and rules_version != ruleset.version:
        raise ValueError(
            f"rules_version {rules_version!r} does not match ruleset {ruleset.version!r}"
        )

    canonical = _canonical_documents(documents)
    failures: list[FailureDetail] = []
    field_results: list[FieldResult] = []
    missing_documents: list[str] = []

    for rule in ruleset.rules:
        rule_missing_documents: list[str] = []
        rule_missing_fields: list[str] = []
        values: dict[str, Any] = {}

        for document_key in rule.required_in:
            if document_key not in canonical:
                rule_missing_documents.append(document_key)
                continue

            fields = canonical[document_key]
            raw_value = fields.get(rule.field_name)
            if raw_value is None or str(raw_value).strip() == "":
                rule_missing_fields.append(document_key)
            else:
                values[document_key] = raw_value

        rule_failures: list[FailureDetail] = []
        for document_key in rule_missing_documents:
            if document_key not in missing_documents:
                missing_documents.append(document_key)

        if rule_missing_documents:
            detail = FailureDetail(
                code=FindingCode.MISSING_DOCUMENT.value,
                message=(
                    f"Missing required documents for field {rule.field_name!r}: "
                    f"{', '.join(rule_missing_documents)}"
                ),
                documents=tuple(rule_missing_documents),
                values=dict(values),
            )
            rule_failures.append(detail)
            failures.append(detail)

        if rule_missing_fields:
            detail = FailureDetail(
                code=FindingCode.MISSING_FIELD.value,
                message=(
                    f"Field {rule.field_name!r} is missing from: "
                    f"{', '.join(rule_missing_fields)}"
                ),
                documents=tuple(rule_missing_fields),
                values=dict(values),
            )
            rule_failures.append(detail)
            failures.append(detail)

        if rule_missing_documents or rule_missing_fields:
            field_results.append(
                FieldResult(
                    field_name=rule.field_name,
                    passed=False,
                    values=dict(values),
                    failures=rule_failures,
                )
            )
            continue

        required_documents = list(rule.required_in)
        for index, left_document in enumerate(required_documents):
            for right_document in required_documents[index + 1 :]:
                left_value = values[left_document]
                right_value = values[right_document]

                equal = _values_equal(
                    rule.comparison,
                    left_value,
                    right_value,
                    rule.tolerance,
                )
                if rule.field_name == "hs_code":
                    equal = (
                        equal
                        and re.fullmatch(r"\d{10}", str(left_value).strip()) is not None
                        and re.fullmatch(r"\d{10}", str(right_value).strip()) is not None
                    )

                if not equal:
                    detail = FailureDetail(
                        code=FindingCode.MISMATCH.value,
                        message=(
                            f"{rule.field_name}: mismatch between "
                            f"{left_document}={left_value!s} and "
                            f"{right_document}={right_value!s}"
                        ),
                        documents=(left_document, right_document),
                        values={
                            left_document: left_value,
                            right_document: right_value,
                        },
                    )
                    rule_failures.append(detail)
                    failures.append(detail)

        field_results.append(
            FieldResult(
                field_name=rule.field_name,
                passed=not rule_failures,
                values=dict(values),
                failures=rule_failures,
            )
        )

    input_documents = {
        key: (
            document_ids.get(key)
            if document_ids and document_ids.get(key)
            else _hash_fields(fields)
        )
        for key, fields in documents.items()
    }

    return CheckResult(
        rules_version=ruleset.version,
        checked_at=checked_at or datetime.now(UTC),
        input_documents=input_documents,
        field_values=dict(documents),
        passed=not failures,
        field_results=field_results,
        missing_documents=missing_documents,
        failures=failures,
    )
