"""The queue: the register ordered by what costs money and what blocks lodgement.

A clerk works top-down. That ordering has to be defensible, so it is a pure
function of facts the register already holds — never a model guess and never an
estimate:

* **Money first.** A shipment past its free days outranks everything; the
  further past, the higher (capped, so one abandoned file cannot bury the rest).
* **The clock next.** Inside the last two free days the countdown itself is the
  urgency, rising as the days run out.
* **Then the paperwork.** No audit run yet, unresolved findings, and mandatory
  documents still missing each add weight, because each one is a reason the
  packet cannot be lodged.
* **Ready to lodge gets its own lift**, because it is the one state where the
  clerk's next action unblocks revenue rather than unblocking information.

Demurrage money appears only when the shipment carries an explicit
``daily_demurrage_rate``: an overdue file with no rate is reported as *unpriced*,
never priced at zero.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from apps.shipments.models import ClearanceStage, Shipment
from apps.shipments.services.milestones import STAGE_ORDER
from apps.shipments.services.triage import ShipmentTriage, triage_shipment

# Money already accruing.
OVERDUE_BASE = 100
OVERDUE_PER_DAY = 10
OVERDUE_DAY_CAP = 10
# The free-time countdown closing in.
FREE_DAYS_BASE = 40
FREE_DAYS_STEP = 10
FREE_DAYS_RISK_THRESHOLD = 2
# Paperwork that stops lodgement.
NO_CHECK_WEIGHT = 25
UNRESOLVED_WEIGHT = 8
UNRESOLVED_CAP = 5
MISSING_DOCUMENT_WEIGHT = 6
MISSING_DOCUMENT_CAP = 4
# Actionability: the packet a clerk can lodge today.
READY_BONUS = 30

# Delivered files leave the queue; everything before gate-out is still work.
ACTIVE_STAGES: tuple[str, ...] = tuple(
    stage for stage in STAGE_ORDER if stage != ClearanceStage.GATE_OUT
)

URGENCY_OVERDUE = "overdue"
URGENCY_DEMURRAGE = "demurrage"
URGENCY_BLOCKED = "blocked"
URGENCY_READY = "ready"
URGENCY_IN_FLIGHT = "in_flight"

URGENCY_ORDER: tuple[str, ...] = (
    URGENCY_OVERDUE,
    URGENCY_DEMURRAGE,
    URGENCY_BLOCKED,
    URGENCY_READY,
    URGENCY_IN_FLIGHT,
)

URGENCY_LABELS: dict[str, str] = {
    URGENCY_OVERDUE: "Past free time",
    URGENCY_DEMURRAGE: "Demurrage risk",
    URGENCY_BLOCKED: "Blocked on paperwork",
    URGENCY_READY: "Ready to lodge",
    URGENCY_IN_FLIGHT: "In flight",
}

DEMURRAGE_CURRENCY = "KES"


@dataclass(frozen=True)
class QueueRow:
    """One shipment as the worklist sees it, once."""

    shipment_id: int
    reference: str
    importer_name: str
    bill_or_awb_number: str
    transport_mode: str
    port_of_discharge: str
    clearance_stage: str
    clearance_stage_label: str
    ata_date: date | None
    free_days_allowed: int | None
    free_days_remaining: int | None
    days_overdue: int
    daily_demurrage_rate: Decimal | None
    demurrage_amount: Decimal | None
    demurrage_currency: str | None
    missing_document_types: tuple[str, ...]
    unresolved_findings: int
    unresolved_mismatches: int
    has_check: bool
    ready_to_lodge: bool
    urgency: str
    urgency_label: str
    score: int
    reasons: tuple[str, ...]


def _stage_label(stage: str) -> str:
    return {
        ClearanceStage.PACKET_RECEIVED: "Packet received",
        ClearanceStage.VERIFIED: "Docs verified",
        ClearanceStage.ENTRY_LODGED: "Entry / IDF lodged",
        ClearanceStage.DUTIES_PAID: "Duties paid",
        ClearanceStage.CUSTOMS_RELEASE: "Customs release",
        ClearanceStage.GATE_OUT: "Gate out / delivered",
    }.get(stage, stage)


def demurrage_accrual(shipment: Shipment, triage: ShipmentTriage) -> Decimal | None:
    """Storage money accrued so far — only when the rate is explicitly on file."""
    free = triage.free_days
    if free is None or free.days_overdue <= 0 or shipment.daily_demurrage_rate is None:
        return None
    return (shipment.daily_demurrage_rate * free.days_overdue).quantize(Decimal("0.01"))


def urgency_for(triage: ShipmentTriage) -> str:
    """Why this row is in the queue at all, in one word."""
    free = triage.free_days
    if free is not None and free.days_overdue > 0:
        return URGENCY_OVERDUE
    if (
        free is not None
        and free.free_days_remaining is not None
        and free.free_days_remaining <= FREE_DAYS_RISK_THRESHOLD
    ):
        return URGENCY_DEMURRAGE
    if triage.ready_to_lodge:
        return URGENCY_READY
    if not triage.has_check or triage.missing_paperwork or triage.unresolved_count:
        return URGENCY_BLOCKED
    return URGENCY_IN_FLIGHT


def priority_score(triage: ShipmentTriage) -> tuple[int, list[str]]:
    """The row's weight and the human reasons behind it, in descending order.

    The triage state already carries the free-day countdown, so this function
    takes no clock of its own: there is exactly one place where "today" enters,
    and that is ``triage_shipment``.
    """
    score = 0
    reasons: list[tuple[int, str]] = []
    free = triage.free_days

    if free is not None and free.days_overdue > 0:
        counted = min(free.days_overdue, OVERDUE_DAY_CAP)
        weight = OVERDUE_BASE + OVERDUE_PER_DAY * counted
        score += weight
        reasons.append(
            (
                weight,
                f"{free.days_overdue} day(s) past free time — storage is charging",
            )
        )
    elif (
        free is not None
        and free.free_days_remaining is not None
        and free.free_days_remaining <= FREE_DAYS_RISK_THRESHOLD
    ):
        # 2 days left -> 20, 1 -> 30, 0 (last free day) -> 40.
        weight = FREE_DAYS_BASE - FREE_DAYS_STEP * free.free_days_remaining
        score += weight
        remaining = free.free_days_remaining
        reasons.append(
            (
                weight,
                (
                    f"{remaining} free day(s) left"
                    if remaining > 0
                    else "Last free day — charges start tomorrow"
                ),
            )
        )

    if not triage.has_check:
        score += NO_CHECK_WEIGHT
        reasons.append((NO_CHECK_WEIGHT, "No document audit has run yet"))

    if triage.unresolved_count:
        counted = min(triage.unresolved_count, UNRESOLVED_CAP)
        weight = UNRESOLVED_WEIGHT * counted
        score += weight
        reasons.append((weight, f"{triage.unresolved_count} unresolved finding(s)"))

    if triage.missing_paperwork:
        counted = min(len(triage.missing_document_types), MISSING_DOCUMENT_CAP)
        weight = MISSING_DOCUMENT_WEIGHT * counted
        score += weight
        reasons.append(
            (
                weight,
                f"{len(triage.missing_document_types)} mandatory document(s) missing",
            )
        )

    if triage.ready_to_lodge:
        score += READY_BONUS
        reasons.append((READY_BONUS, "Packet is complete — nothing blocks lodgement"))

    ordered = sorted(reasons, key=lambda item: (-item[0], item[1]))
    return score, [reason for _weight, reason in ordered]


def row_for(shipment: Shipment, triage: ShipmentTriage) -> QueueRow:
    score, reasons = priority_score(triage)
    free = triage.free_days
    amount = demurrage_accrual(shipment, triage)
    urgency = urgency_for(triage)
    return QueueRow(
        shipment_id=shipment.pk,
        reference=shipment.reference,
        importer_name=shipment.importer_name,
        bill_or_awb_number=shipment.bill_or_awb_number,
        transport_mode=shipment.transport_mode,
        port_of_discharge=shipment.port_of_discharge,
        clearance_stage=shipment.clearance_stage,
        clearance_stage_label=_stage_label(shipment.clearance_stage),
        ata_date=free.ata_date if free else shipment.ata_date,
        free_days_allowed=free.free_days_allowed if free else None,
        free_days_remaining=free.free_days_remaining if free else None,
        days_overdue=free.days_overdue if free else 0,
        daily_demurrage_rate=shipment.daily_demurrage_rate,
        demurrage_amount=amount,
        demurrage_currency=DEMURRAGE_CURRENCY if amount is not None else None,
        missing_document_types=tuple(triage.missing_document_types),
        unresolved_findings=triage.unresolved_count,
        unresolved_mismatches=triage.unresolved_mismatch_count,
        has_check=triage.has_check,
        ready_to_lodge=triage.ready_to_lodge,
        urgency=urgency,
        urgency_label=URGENCY_LABELS[urgency],
        score=score,
        reasons=tuple(reasons),
    )


def active_shipments(queryset):
    """Everything still in the clearing process, with triage's relations prefetched."""
    return (
        queryset.filter(clearance_stage__in=ACTIVE_STAGES)
        .select_related("importer_client")
        .prefetch_related("documents", "check_runs", "discrepancy_resolutions")
    )


def build_queue(shipments, *, today: date | None = None) -> list[QueueRow]:
    """Triage each shipment once, score it, and return the worklist order."""
    rows = [row_for(shipment, triage_shipment(shipment, today=today)) for shipment in shipments]
    # Highest score first; a tie breaks by reference so the order is stable
    # between refreshes and two clerks see the same list.
    return sorted(rows, key=lambda row: (-row.score, row.reference))


def summarise(rows: list[QueueRow]) -> dict:
    """Counts the header shows, plus the exposure the rates actually price."""
    by_urgency = {urgent: 0 for urgent in URGENCY_ORDER}
    for row in rows:
        by_urgency[row.urgency] = by_urgency.get(row.urgency, 0) + 1

    exposure: dict[str, Decimal] = {}
    unpriced_overdue = 0
    for row in rows:
        if row.days_overdue <= 0:
            continue
        if row.demurrage_amount is None or row.demurrage_currency is None:
            unpriced_overdue += 1
            continue
        exposure[row.demurrage_currency] = (
            exposure.get(row.demurrage_currency, Decimal("0")) + row.demurrage_amount
        )

    return {
        "total": len(rows),
        "by_urgency": by_urgency,
        # A string, because this dict bypasses the serializer that would
        # otherwise coerce the Decimal: a float here would put 3750.0 on screen
        # where the contract is 3750.00.
        "exposure": [
            {"currency": currency, "amount": format(amount.quantize(Decimal("0.01")), "f")}
            for currency, amount in sorted(exposure.items())
        ],
        "unpriced_overdue": unpriced_overdue,
    }
