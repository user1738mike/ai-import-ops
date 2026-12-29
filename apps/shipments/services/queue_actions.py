"""Bulk accept: let the machine close the rows it can defend, and only those.

The endpoint is deliberately a *report*, not a transaction: every key comes back
with its own outcome, because a clerk who pressed one button needs to know which
four rows closed and which one still wants a human. A single failing key never
rolls back the ones that worked — they were independent decisions.

The gate is ``BULK_ACCEPT_THRESHOLD`` (0.80) against the recommendation's own
confidence. Everything below it is skipped with a reason, never silently.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from apps.compliance.models import ResolutionAction
from apps.compliance.services.recommendations import BULK_ACCEPT_THRESHOLD
from apps.compliance.services.resolution import ResolutionError, resolve_discrepancy
from apps.shipments.services.exception_queue import (
    EXCEPTION_DISCREPANCY,
    ExceptionRow,
    build_exceptions,
)

ACCEPTED = "accepted"
SKIPPED = "skipped"
FAILED = "failed"


def _action_for(row: ExceptionRow) -> str | None:
    """Map the recommended document onto the resolution action it implies."""
    recommendation = row.recommended_action
    if recommendation is None:
        return None
    documents = list(row.documents)
    if len(documents) == 2:
        if recommendation.document == documents[0]:
            return ResolutionAction.ACCEPT_SOURCE_A
        if recommendation.document == documents[1]:
            return ResolutionAction.ACCEPT_SOURCE_B
    return None


def bulk_accept(
    shipments,
    keys: list[str],
    *,
    actor=None,
    threshold: Decimal = BULK_ACCEPT_THRESHOLD,
) -> dict[str, Any]:
    """Apply recommendations for ``keys``; report each one individually."""
    shipments = list(shipments)
    index = {row.exception_key: row for row in build_exceptions(shipments)}
    by_id = {shipment.pk: shipment for shipment in shipments}
    results: list[dict[str, Any]] = []
    handled: set[str] = set()

    for key in keys:
        if key in handled:
            results.append(
                {
                    "exception_key": key,
                    "status": SKIPPED,
                    "message": "Already handled earlier in this batch.",
                    "resolution_id": None,
                }
            )
            continue
        handled.add(key)

        row = index.get(key)
        if row is None:
            results.append(
                {
                    "exception_key": key,
                    "status": FAILED,
                    "message": (
                        "This exception is no longer open — it was resolved or the "
                        "file changed. Refresh the queue."
                    ),
                    "resolution_id": None,
                }
            )
            continue

        if row.exception_type != EXCEPTION_DISCREPANCY:
            results.append(
                {
                    "exception_key": key,
                    "status": SKIPPED,
                    "message": (
                        "This exception is repaired by uploading or entering data; "
                        "there is nothing to accept."
                    ),
                    "resolution_id": None,
                }
            )
            continue

        recommendation = row.recommended_action
        if recommendation is None:
            results.append(
                {
                    "exception_key": key,
                    "status": SKIPPED,
                    "message": "No recommendation: both sources look well formed.",
                    "resolution_id": None,
                }
            )
            continue

        if recommendation.confidence < threshold:
            results.append(
                {
                    "exception_key": key,
                    "status": SKIPPED,
                    "message": (
                        f"Confidence {recommendation.confidence:.2f} is below the "
                        f"{threshold:.2f} bulk threshold — a clerk has to decide."
                    ),
                    "resolution_id": None,
                }
            )
            continue

        action = _action_for(row)
        if action is None:
            results.append(
                {
                    "exception_key": key,
                    "status": SKIPPED,
                    "message": (
                        "The recommended source is not one of the two documents in "
                        "conflict; use the drawer to resolve it by hand."
                    ),
                    "resolution_id": None,
                }
            )
            continue

        shipment = by_id.get(row.shipment_id)
        if shipment is None:
            results.append(
                {
                    "exception_key": key,
                    "status": FAILED,
                    "message": "The shipment for this exception could not be loaded.",
                    "resolution_id": None,
                }
            )
            continue

        try:
            resolution, _check_run = resolve_discrepancy(
                shipment,
                key,
                action=action,
                reason=f"Bulk accept: {recommendation.reason}",
                actor=actor,
            )
        except ResolutionError as error:
            results.append(
                {
                    "exception_key": key,
                    "status": FAILED,
                    "message": str(error),
                    "resolution_id": None,
                }
            )
            continue

        results.append(
            {
                "exception_key": key,
                "status": ACCEPTED,
                "message": f"Accepted {recommendation.document} — {recommendation.reason}",
                "resolution_id": resolution.pk,
            }
        )

    return {
        "results": results,
        "accepted": sum(1 for result in results if result["status"] == ACCEPTED),
        "skipped": sum(1 for result in results if result["status"] == SKIPPED),
        "failed": sum(1 for result in results if result["status"] == FAILED),
        "threshold": format(threshold.quantize(Decimal("0.01")), "f"),
    }
