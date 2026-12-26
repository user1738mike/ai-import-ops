"""Audit trail for compliance checks: reproducible, disputable records."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from apps.compliance.rules.registry import (
    CURRENT_VERSION,
)


@dataclass(frozen=True)
class FailureDetail:
    code: str
    message: str
    documents: tuple[str, ...]
    values: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class FieldResult:
    field_name: str
    passed: bool
    values: dict[str, Any]
    failures: list[FailureDetail]


@dataclass(frozen=True)
class CheckResult:
    rules_version: str
    checked_at: datetime
    passed: bool
    field_results: list[FieldResult]
    missing_documents: list[str]
    input_documents: dict[str, str] = field(default_factory=dict)
    field_values: dict[str, dict[str, Any]] = field(default_factory=dict)
    failures: list[FailureDetail] = field(default_factory=list)
    unextractable_documents: list[str] = field(default_factory=list)
    extraction_run_ids: dict[str, int] = field(default_factory=dict)


def hash_document_fields(fields: dict[str, Any]) -> str:
    """Stable SHA-256 over a document's extracted field dictionary."""
    canonical = json.dumps(fields, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _resolve_input_documents(
    document_set: dict[str, dict[str, Any]],
    document_ids: dict[str, str] | None,
) -> dict[str, str]:
    """Prefer caller-supplied document IDs; hash the extracted fields otherwise."""
    if document_ids:
        return {
            key: document_ids.get(key) or hash_document_fields(fields)
            for key, fields in document_set.items()
        }
    return {key: hash_document_fields(fields) for key, fields in document_set.items()}


def run_cross_field_audit(
    document_set: dict[str, dict[str, Any]],
    version: str = CURRENT_VERSION,
    checked_at: datetime | None = None,
    document_ids: dict[str, str] | None = None,
) -> CheckResult:
    """Run the pure checker and return the field-level audit dataclass."""
    from apps.compliance.rules.registry import get_rules
    from apps.compliance.services.checker import run_check

    result = run_check(
        documents=document_set,
        ruleset=get_rules(version),
        checked_at=checked_at,
        document_ids=document_ids,
        rules_version=version,
    )
    return result
