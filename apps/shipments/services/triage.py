"""Exception-first triage for the control tower.

One pass over a shipment's already-prefetched relations answers every question
the landing view asks: which mandatory documents are missing, how many
discrepancies are unresolved, whether the packet may be lodged, and how much
free storage time is left at the port.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta

from apps.compliance.discrepancies import iter_findings
from apps.compliance.models import DiscrepancyResolution
from apps.compliance.rules.acd_v1 import required_document_types as mandatory_documents
from apps.documents.taxonomy import (
    CANONICAL_DOCUMENT_TYPES,
    TRANSPORT_DOCUMENT_FAMILY,
    resolve_required_documents,
)
from apps.shipments.models import CheckRun, Shipment

# Free storage days granted at arrival, by lane. Editable per shipment.
FREE_DAY_DEFAULTS: dict[tuple[str, str], int] = {
    ("sea", "KEMBA"): 4,
    ("air", "KENBO"): 2,
}

# A packet inside this many free days counts as a demurrage risk.
DEMURRAGE_RISK_THRESHOLD_DAYS = 2
# Free days left that turn the countdown amber rather than green.
DAYS_TIGHT_THRESHOLD = 3


def free_days_allowed(shipment: Shipment) -> int | None:
    """Days of free storage, explicit on the shipment or from the lane default."""
    if shipment.free_days_allowed is not None:
        return shipment.free_days_allowed
    return FREE_DAY_DEFAULTS.get((shipment.transport_mode, shipment.port_of_discharge))


@dataclass(frozen=True)
class FreeDays:
    ata_date: date | None
    free_days_allowed: int | None
    free_days_remaining: int | None
    days_overdue: int
    status: str

    @property
    def demurrage_risk(self) -> bool:
        return (
            self.free_days_remaining is not None
            and self.free_days_remaining <= DEMURRAGE_RISK_THRESHOLD_DAYS
        )


def free_days_state(shipment: Shipment, *, today: date | None = None) -> FreeDays:
    """Remaining free storage time, from the ATA and the allowed days."""
    allowed = free_days_allowed(shipment)
    if shipment.ata_date is None or allowed is None:
        return FreeDays(
            ata_date=shipment.ata_date,
            free_days_allowed=allowed,
            free_days_remaining=None,
            days_overdue=0,
            status="awaiting_ata",
        )
    reference = today or date.today()
    remaining = (shipment.ata_date + timedelta(days=allowed) - reference).days
    if remaining < 0:
        return FreeDays(
            ata_date=shipment.ata_date,
            free_days_allowed=allowed,
            free_days_remaining=remaining,
            days_overdue=-remaining,
            status="overdue",
        )
    # The last free day is remaining == 0: storage charges start the next day.
    return FreeDays(
        ata_date=shipment.ata_date,
        free_days_allowed=allowed,
        free_days_remaining=remaining,
        days_overdue=0,
        status="tight" if remaining <= DAYS_TIGHT_THRESHOLD else "healthy",
    )


@dataclass
class ShipmentTriage:
    missing_document_types: list[str] = field(default_factory=list)
    mismatch_count: int = 0
    unresolved_mismatch_count: int = 0
    unresolved_count: int = 0
    unextractable_document_types: list[str] = field(default_factory=list)
    has_check: bool = False
    ready_to_lodge: bool = False
    free_days: FreeDays | None = None

    @property
    def missing_paperwork(self) -> bool:
        return bool(self.missing_document_types)

    @property
    def demurrage_risk(self) -> bool:
        return bool(self.free_days and self.free_days.demurrage_risk)


def _latest_check_run(shipment: Shipment) -> CheckRun | None:
    check_runs = [run for run in shipment.check_runs.all() if not run.stale]
    if not check_runs:
        return None
    return max(check_runs, key=lambda run: (run.checked_at, run.pk))


def _resolved_keys(shipment: Shipment) -> set[str]:
    resolved: dict[str, DiscrepancyResolution] = {}
    for resolution in sorted(
        shipment.discrepancy_resolutions.all(),
        key=lambda row: (row.resolved_at, row.pk),
        reverse=True,
    ):
        resolved.setdefault(resolution.finding_key, resolution)
    return set(resolved)


def required_document_types(shipment: Shipment, check_run: CheckRun | None) -> list[str]:
    """The mandatory packet this shipment must carry, mode-aware.

    This is the mode's mandatory set from the ACD rule set — commercial
    invoice, packing list, and one transport document — not the union of every
    field rule's carriers: a certificate of origin is never "missing" for a
    shipment that does not need one. Road and rail have no owned transport
    schema yet, so they accept either transport document.
    """
    mode = shipment.transport_mode
    mandatory = set(mandatory_documents(mode)) if mode else set()
    if not mandatory:
        mandatory = {"commercial_invoice", "packing_list"} | set(TRANSPORT_DOCUMENT_FAMILY)
    if mode in {"road", "rail"}:
        mandatory |= set(TRANSPORT_DOCUMENT_FAMILY)

    ordered = [
        document_type for document_type in CANONICAL_DOCUMENT_TYPES if document_type in mandatory
    ]
    uploaded = {document.document_type for document in shipment.documents.all()}
    return resolve_required_documents(ordered, uploaded, mode)


def triage_shipment(shipment: Shipment, *, today: date | None = None) -> ShipmentTriage:
    """Everything the control tower needs about one shipment.

    Expects ``documents``, ``check_runs``, and ``discrepancy_resolutions`` to be
    prefetched; without that it still works, just with more queries.
    """
    check_run = _latest_check_run(shipment)
    uploaded = {document.document_type for document in shipment.documents.all()}
    required = required_document_types(shipment, check_run)
    missing = [document_type for document_type in required if document_type not in uploaded]

    findings = iter_findings(check_run.result) if check_run else []
    resolved = _resolved_keys(shipment)
    unresolved = [finding for finding in findings if finding["finding_key"] not in resolved]
    mismatches = [finding for finding in findings if finding["code"] == "mismatch"]
    unextractable = list(check_run.result.get("unextractable_documents", [])) if check_run else []

    return ShipmentTriage(
        missing_document_types=missing,
        mismatch_count=len(mismatches),
        unresolved_mismatch_count=sum(1 for finding in unresolved if finding["code"] == "mismatch"),
        unresolved_count=len(unresolved),
        unextractable_document_types=unextractable,
        has_check=check_run is not None,
        ready_to_lodge=bool(check_run and not missing and not unextractable and not unresolved),
        free_days=free_days_state(shipment, today=today),
    )


@dataclass
class TriageSummary:
    all_active: int = 0
    missing_paperwork: int = 0
    data_mismatches: int = 0
    demurrage_risk: int = 0
    ready_to_lodge: int = 0


def summarise(shipments: Iterable[Shipment], *, today: date | None = None) -> TriageSummary:
    """Count each triage bucket in one pass over the shipments."""
    summary = TriageSummary()
    for shipment in shipments:
        triage = triage_shipment(shipment, today=today)
        summary.all_active += 1
        if triage.missing_paperwork:
            summary.missing_paperwork += 1
        if triage.unresolved_mismatch_count > 0:
            summary.data_mismatches += 1
        if triage.demurrage_risk:
            summary.demurrage_risk += 1
        if triage.ready_to_lodge:
            summary.ready_to_lodge += 1
    return summary
