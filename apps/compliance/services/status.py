"""One definition of a shipment's compliance status payload.

Both the status endpoint and the discrepancy-resolution endpoint answer the
same question — what is missing, what conflicts, what has a reviewer already
settled, and may this packet be lodged — so the answer is built once here.
"""

from __future__ import annotations

from typing import Any

from apps.compliance.discrepancies import iter_findings
from apps.compliance.models import DiscrepancyResolution
from apps.compliance.rules.registry import current_version, get_ruleset
from apps.documents.models import Document
from apps.documents.taxonomy import resolve_required_documents
from apps.shipments.models import CheckRun, Shipment


def latest_resolutions(shipment: Shipment) -> dict[str, DiscrepancyResolution]:
    """The most recent resolution per finding key, newest first."""
    resolutions: dict[str, DiscrepancyResolution] = {}
    for resolution in shipment.discrepancy_resolutions.order_by("-resolved_at", "-pk"):
        resolutions.setdefault(resolution.finding_key, resolution)
    return resolutions


def _resolution_payload(resolution: DiscrepancyResolution) -> dict[str, Any]:
    return {
        "id": resolution.pk,
        "resolution_action": resolution.resolution_action,
        "accepted_document": resolution.accepted_document,
        "reason": resolution.reason,
        "resolved_by": resolution.resolved_by_id,
        "resolved_by_username": (
            resolution.resolved_by.get_username() if resolution.resolved_by else None
        ),
        "resolved_at": resolution.resolved_at,
    }


def discrepancy_payload(
    shipment: Shipment,
    check_run: CheckRun | None,
) -> list[dict[str, Any]]:
    """Every finding of the latest check, keyed, typed, and resolution-aware."""
    if check_run is None:
        return []
    resolutions = latest_resolutions(shipment)
    payload: list[dict[str, Any]] = []
    for finding in iter_findings(check_run.result):
        resolution = resolutions.get(finding["finding_key"])
        payload.append(
            {
                **finding,
                "resolution": _resolution_payload(resolution) if resolution else None,
                "unresolved": resolution is None,
            }
        )
    return payload


def checklist_payload(shipment: Shipment, check_run: CheckRun | None) -> list[dict[str, Any]]:
    """Mode-aware required-document matrix for this shipment."""
    ruleset = get_ruleset(check_run.rules_version if check_run else current_version())
    required_types = tuple(
        dict.fromkeys(document_type for rule in ruleset.rules for document_type in rule.required_in)
    )
    uploaded_types = set(
        Document.objects.filter(shipment=shipment).values_list("document_type", flat=True)
    )
    recorded_missing = check_run.result.get("missing_documents", []) if check_run else []
    # A sea shipment carries a bill of lading, an air shipment an airway bill:
    # collapse the transport pair to the one this shipment needs.
    expected_types = resolve_required_documents(
        list(required_types),
        uploaded_types,
        shipment.transport_mode,
    )
    return [
        {
            "document_type": document_type,
            "uploaded": document_type in uploaded_types,
            "missing": document_type not in uploaded_types or document_type in recorded_missing,
        }
        for document_type in expected_types
    ]


def shipment_status_payload(shipment: Shipment, check_run: CheckRun | None) -> dict[str, Any]:
    """Checklist, keyed discrepancies, and review-adjusted readiness."""
    checklist = checklist_payload(shipment, check_run)
    discrepancies = discrepancy_payload(shipment, check_run)
    unextractable = list(check_run.result.get("unextractable_documents", [])) if check_run else []
    missing = any(item["missing"] for item in checklist)
    unresolved = [item for item in discrepancies if item["unresolved"]]
    return {
        "shipment_id": shipment.pk,
        "check_run": check_run,
        "missing_document_checklist": checklist,
        "discrepancies": discrepancies,
        "unresolved_discrepancy_count": len(unresolved),
        "unextractable_documents": unextractable,
        # Readiness is about the reviewer's packet, not the raw engine verdict:
        # a resolved conflict no longer blocks, while every unresolved finding
        # (including the ones that cannot be resolved) and every missing
        # document still does.
        "ready_for_lodgement": bool(
            check_run and not missing and not unextractable and not unresolved
        ),
    }
