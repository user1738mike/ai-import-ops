"""Clearance milestones: stage gates, the append-only event log, and demurrage.

A stage is only "reached" when the packet actually supports it. Advancing past
*Docs verified* is refused while any mandatory document is missing, any
extraction is unreadable, or any cross-document finding is unresolved — the
response carries the exact blockers so the UI never has to guess.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.compliance.services.status import shipment_status_payload
from apps.shipments.models import CheckRun, ClearanceEvent, ClearanceStage, Shipment
from apps.shipments.services.triage import free_days_state

STAGE_ORDER: tuple[str, ...] = tuple(ClearanceStage.values)

STAGE_LABELS: dict[str, str] = {
    ClearanceStage.PACKET_RECEIVED: "Packet received",
    ClearanceStage.VERIFIED: "Docs verified",
    ClearanceStage.ENTRY_LODGED: "Entry / IDF lodged",
    ClearanceStage.DUTIES_PAID: "Duties paid",
    ClearanceStage.CUSTOMS_RELEASE: "Customs release",
    ClearanceStage.GATE_OUT: "Gate out / delivered",
}

# The stage a shipment cannot leave until the packet is clean.
GATE_STAGE = ClearanceStage.VERIFIED


class StageError(ValueError):
    """The requested stage transition is not allowed."""


@dataclass(frozen=True)
class Blocker:
    code: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return {"code": self.code, "message": self.message}


def _latest_check_run(shipment: Shipment) -> CheckRun | None:
    return (
        CheckRun.objects.filter(shipment=shipment, stale=False)
        .order_by("-checked_at", "-pk")
        .first()
    )


def stage_blockers(shipment: Shipment) -> list[Blocker]:
    """Everything that stops this packet leaving *Docs verified*."""
    check_run = _latest_check_run(shipment)
    blockers: list[Blocker] = []
    if check_run is None:
        blockers.append(
            Blocker(
                "no_check",
                "Run the document audit before advancing past docs verified.",
            )
        )
        return blockers

    status_payload = shipment_status_payload(shipment, check_run)
    missing = [
        item["document_type"]
        for item in status_payload["missing_document_checklist"]
        if item["missing"]
    ]
    if missing:
        blockers.append(
            Blocker(
                "missing_documents",
                "Mandatory documents still missing: " + ", ".join(missing) + ".",
            )
        )
    for document_type in status_payload["unextractable_documents"]:
        blockers.append(
            Blocker(
                "unextractable_document",
                f"{document_type} has no readable text; enter its fields manually or re-upload it.",
            )
        )
    for discrepancy in status_payload["discrepancies"]:
        if not discrepancy["unresolved"]:
            continue
        blockers.append(
            Blocker(
                f"unresolved:{discrepancy['code']}",
                f"{discrepancy['message']} ({discrepancy['field_name']})",
            )
        )
    return blockers


@dataclass(frozen=True)
class StageAdvance:
    shipment: Shipment
    stage: str
    blockers: list[Blocker]

    @property
    def advanced(self) -> bool:
        return not self.blockers


def _record(shipment: Shipment, stage: str, actor, note: str = "") -> ClearanceEvent:
    event, _created = ClearanceEvent.objects.get_or_create(
        shipment=shipment,
        stage=stage,
        defaults={"actor": actor, "note": note, "occurred_at": timezone.now()},
    )
    return event


def advance_stage(shipment: Shipment, actor, target: str | None = None) -> StageAdvance:
    """Move to the next stage, or to ``target``, recording who did it and when."""
    current_index = STAGE_ORDER.index(shipment.clearance_stage)
    if target is not None and target not in STAGE_ORDER:
        raise StageError(f"Unknown clearance stage: {target}.")
    if target is not None and STAGE_ORDER.index(target) <= current_index:
        raise StageError("A shipment can only advance to a later stage.")
    next_stage = target or (
        STAGE_ORDER[current_index + 1] if current_index + 1 < len(STAGE_ORDER) else None
    )
    if next_stage is None:
        raise StageError("This shipment is already at the final stage.")

    # Every transition out of the verified gate needs a clean packet; earlier
    # transitions (packet received -> verified) are exactly when you clean it.
    blockers = stage_blockers(shipment) if current_index >= STAGE_ORDER.index(GATE_STAGE) else []
    if blockers:
        return StageAdvance(shipment=shipment, stage=next_stage, blockers=blockers)

    with transaction.atomic():
        shipment.clearance_stage = next_stage
        shipment.save(update_fields=["clearance_stage"])
        _record(shipment, next_stage, actor)
        if current_index < STAGE_ORDER.index(GATE_STAGE) and target is None:
            # A packet that skipped the explicit "verified" step still gets the
            # earlier stages recorded so the timeline is never empty.
            for earlier in STAGE_ORDER[: current_index + 1]:
                _record(shipment, earlier, actor)
    return StageAdvance(shipment=shipment, stage=next_stage, blockers=[])


def milestone_payload(shipment: Shipment) -> dict[str, Any]:
    """The six-stage timeline with actors, plus the current gate state."""
    events = {event.stage: event for event in shipment.clearance_events.all()}
    current_index = STAGE_ORDER.index(shipment.clearance_stage)
    check_run = _latest_check_run(shipment)
    stages = []
    for index, stage in enumerate(STAGE_ORDER):
        event = events.get(stage)
        stages.append(
            {
                "stage": stage,
                "label": STAGE_LABELS[stage],
                # You are here: everything behind is done, everything ahead open.
                "status": (
                    "completed"
                    if index < current_index
                    else "current" if index == current_index else "pending"
                ),
                "occurred_at": event.occurred_at if event else None,
                "actor": event.actor.username if event and event.actor else None,
                "note": event.note if event else "",
            }
        )

    next_index = current_index + 1
    blockers = stage_blockers(shipment) if current_index >= STAGE_ORDER.index(GATE_STAGE) else []
    return {
        "shipment_id": shipment.pk,
        "reference": shipment.reference,
        "current_stage": shipment.clearance_stage,
        "stages": stages,
        "next_stage": STAGE_ORDER[next_index] if next_index < len(STAGE_ORDER) else None,
        "blockers": [blocker.as_dict() for blocker in blockers],
        "is_final": next_index >= len(STAGE_ORDER),
        "check": (
            {
                "rules_version": check_run.rules_version,
                "checked_at": check_run.checked_at,
                "passed": check_run.passed,
            }
            if check_run
            else None
        ),
        "days_in_stage": _days_in_stage(shipment),
        "history": [
            {
                "stage": event.stage,
                "label": STAGE_LABELS.get(event.stage, event.stage),
                "actor": event.actor.username if event.actor else None,
                "occurred_at": event.occurred_at,
                "note": event.note,
            }
            for event in shipment.clearance_events.all()
        ],
    }


def _days_in_stage(shipment: Shipment) -> int:
    latest = shipment.clearance_events.first()
    if latest is None:
        return (timezone.now() - shipment.created_at).days
    return max(0, (timezone.now() - latest.occurred_at).days)


def demurrage_payload(shipment: Shipment, *, today: date | None = None) -> dict[str, Any]:
    """Free-day countdown plus monetary demurrage only when a rate exists."""
    free = free_days_state(shipment, today=today)
    rate: Decimal | None = shipment.daily_demurrage_rate
    monetary = None
    if rate is not None and free.days_overdue > 0:
        monetary = {
            "days_overdue": free.days_overdue,
            "daily_rate": rate,
            "amount": rate * free.days_overdue,
            "currency": "KES",
        }
    if rate is not None and free.days_overdue > 0:
        notice = (
            f"{free.days_overdue} day(s) past free time at {rate} KES/day; "
            "the fee is your contracted rate, not an estimate."
        )
    elif rate is None and free.days_overdue > 0:
        notice = (
            f"Not configured — enter an explicit daily rate to price "
            f"{free.days_overdue} overdue day(s)."
        )
    elif free.status == "awaiting_ata":
        notice = "Record the ATA to start the free-time clock."
    elif free.free_days_remaining is not None:
        notice = (
            f"{free.free_days_remaining} of {free.free_days_allowed} free days remain "
            f"on the {shipment.transport_mode or 'import'} clock."
        )
    else:
        notice = ""
    return {
        "ata_date": free.ata_date,
        "free_days_allowed": free.free_days_allowed,
        "free_days_remaining": free.free_days_remaining,
        "days_overdue": free.days_overdue,
        "status": free.status,
        "daily_demurrage_rate": rate,
        "demurrage_configured": rate is not None,
        "monetary_demurrage": monetary,
        "notice": notice,
    }
