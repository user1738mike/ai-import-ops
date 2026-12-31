"""Recording a reviewer's decision about one cross-document discrepancy."""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from apps.compliance.discrepancies import is_resolvable
from apps.compliance.models import DiscrepancyResolution, ResolutionAction
from apps.compliance.services.copilot import (
    CopilotRecommendation,
    recommend_for_finding,
)
from apps.shipments.models import CheckRun, Shipment
from apps.shipments.services.orchestration import run_check_for_shipment


class ResolutionError(ValueError):
    """A resolution that cannot be recorded, with the reason why."""


class UnknownFinding(ResolutionError):
    """The finding key does not belong to the shipment's latest check."""


class NotResolvable(ResolutionError):
    """The finding describes missing data, not a conflict."""


class NoRecommendation(ResolutionError):
    """The copilot has nothing to accept for this finding yet."""


def _accepted_document(action: str, documents: list[str]) -> str:
    """The document a source-A or source-B decision accepts."""
    if action not in {ResolutionAction.ACCEPT_SOURCE_A, ResolutionAction.ACCEPT_SOURCE_B}:
        return ""
    if len(documents) != 2:
        raise ResolutionError(
            "Accepting a source requires a cross-document conflict between exactly "
            "two documents; use an override with a reason for this finding."
        )
    if action == ResolutionAction.ACCEPT_SOURCE_A:
        return documents[0]
    return documents[1]


def resolve_discrepancy(
    shipment: Shipment,
    finding_key: str,
    *,
    action: str,
    reason: str = "",
    actor=None,
    check_run: CheckRun | None = None,
) -> tuple[DiscrepancyResolution, CheckRun]:
    """Append a resolution for one finding and refresh the shipment check.

    Resolution never rewrites document values: it records that a reviewer
    accepted a known conflict. The immutable ``CheckRun`` keeps reporting the
    conflict; readiness stops counting it because a resolution exists.
    """
    from apps.compliance.discrepancies import iter_findings

    if check_run is None:
        check_run = (
            CheckRun.objects.filter(shipment=shipment, stale=False)
            .order_by("-checked_at", "-pk")
            .first()
        )
    if check_run is None:
        raise UnknownFinding("Run a compliance check before resolving a discrepancy.")

    finding = next(
        (
            candidate
            for candidate in iter_findings(check_run.result)
            if candidate["finding_key"] == finding_key
        ),
        None,
    )
    if finding is None:
        raise UnknownFinding(
            "No finding with this key exists in the shipment's latest check. "
            "Re-run the check and try again."
        )
    if not is_resolvable(finding["code"]):
        raise NotResolvable(
            f"A {finding['code']} finding is repaired by uploading or entering the "
            "missing data; it cannot be acknowledged away."
        )

    accepted_document = _accepted_document(action, finding["documents"])
    copilot_reason = ""
    if action == ResolutionAction.ACCEPT_RECOMMENDED:
        recommendation: CopilotRecommendation = recommend_for_finding(shipment, finding)
        if recommendation.recommended_document_type is None:
            raise NoRecommendation(
                recommendation.reasons[0]
                if recommendation.reasons
                else "The copilot has no recommendation for this finding."
            )
        if recommendation.recommended_document_type not in finding["documents"]:
            raise NoRecommendation(
                "The copilot's recommendation does not name a document in this conflict."
            )
        accepted_document = recommendation.recommended_document_type
        copilot_reason = (
            f"Copilot recommendation ({format(recommendation.confidence, 'f')}): "
            + " ".join(recommendation.reasons[:2])
        )

    with transaction.atomic():
        Shipment.objects.select_for_update().only("pk").get(pk=shipment.pk)
        resolution = DiscrepancyResolution.objects.create(
            shipment=shipment,
            finding_key=finding["finding_key"],
            finding_code=finding["code"],
            field_name=finding["field_name"],
            documents=finding["documents"],
            resolution_action=action,
            accepted_document=accepted_document,
            reason=(reason.strip() or copilot_reason)[:2000],
            resolved_by=actor,
            resolved_at=timezone.now(),
        )
        refreshed_check_run = run_check_for_shipment(shipment)

    return resolution, refreshed_check_run
