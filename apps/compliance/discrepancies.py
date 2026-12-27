"""Stable identities for checker findings, so a resolution can outlive a run.

A finding is addressed by ``sha1(code | field_name | sorted document types)``.
The key deliberately excludes the offending values: a reviewer who accepts a
conflict is deciding that this *kind* of conflict on this *field* between these
*documents* is settled, and that decision must survive the next check run and
any re-upload that produces the same conflict with new numbers.

Only conflicts can be resolved. A missing document or a missing field is
repaired by uploading the paperwork or entering the value, never acknowledged
away, so those codes are not resolvable and always block readiness.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterable
from typing import Any

from apps.compliance.rules.base import FindingCode

RESOLVABLE_FINDING_CODES: frozenset[str] = frozenset(
    {
        FindingCode.MISMATCH.value,
        FindingCode.MISSING_WEIGHT_UNIT.value,
    }
)


def finding_key(code: str, field_name: str | None, documents: Iterable[str]) -> str:
    """Deterministic identifier for one finding of one field comparison."""
    payload = "|".join(
        [
            str(code),
            str(field_name or ""),
            ",".join(sorted(str(document) for document in documents)),
        ]
    )
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()


def is_resolvable(code: str | None) -> bool:
    """True when a reviewer may settle this finding instead of fixing it."""
    return str(code or "") in RESOLVABLE_FINDING_CODES


def iter_findings(check_result: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Flatten a persisted check result into keyed, addressable findings."""
    if not isinstance(check_result, dict):
        return []
    findings: list[dict[str, Any]] = []
    for field_result in check_result.get("field_results") or []:
        if not isinstance(field_result, dict):
            continue
        field_name = str(field_result.get("field_name") or "")
        for failure in field_result.get("failures") or []:
            if not isinstance(failure, dict):
                continue
            code = str(failure.get("code") or "")
            documents = [str(document) for document in failure.get("documents") or []]
            findings.append(
                {
                    "finding_key": finding_key(code, field_name, documents),
                    "code": code,
                    "field_name": field_name,
                    "documents": documents,
                    "message": str(failure.get("message") or ""),
                    "values": failure.get("values") or {},
                    "severity": "error",
                    "resolvable": is_resolvable(code),
                }
            )
    return findings
