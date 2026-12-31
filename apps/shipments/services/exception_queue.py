"""The exception queue: one row per thing that stops a file from moving.

The Phase 2 queue is *exception*-shaped, not shipment-shaped. A file with three
conflicts and a missing packing list is four rows, because a clerk closes four
separate items and the score belongs to the item, not to the folder.

Money at risk is the contract from the brief, computed and never guessed:

    duty value at risk = landed cost total (latest valuation)
                         × unresolved discrepancies
    demurrage risk     = days_overdue × daily_demurrage_rate (when configured)

Two honesty rules survive from Phase 1 and are load-bearing here:

* **Unpriced is not zero.** A file with conflicts but no valuation has an
  unknown duty exposure; it is reported as unpriced, never priced at 0.00.
* **Two currencies are not one number.** Demurrage is KES and a valuation may be
  in USD. When both exist in different currencies the row reports the parts and
  says the total is unpriced, rather than adding dollars to shillings.

A row's ``recommended_action`` comes from
``apps.compliance.services.recommendations`` and only exists when a checkable
signal picked a side; ``recommendation_confidence`` is the number bulk accept
compares against its threshold.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from django.db.models import ObjectDoesNotExist
from rest_framework.exceptions import ValidationError

from apps.compliance.discrepancies import is_resolvable
from apps.compliance.rules.base import FindingCode
from apps.compliance.services.recommendations import (
    Recommendation,
    recommend_for_finding,
)
from apps.compliance.services.status import shipment_status_payload
from apps.documents.taxonomy import document_type_label
from apps.shipments.models import ClearanceStage, Shipment
from apps.shipments.services.milestones import STAGE_ORDER
from apps.shipments.services.triage import ShipmentTriage, triage_shipment

EXCEPTION_DISCREPANCY = "discrepancy"
EXCEPTION_MISSING_DOCUMENT = "missing_document"
EXCEPTION_UNEXTRACTABLE = "unextractable_document"
EXCEPTION_AUDIT_PENDING = "audit_pending"

EXCEPTION_LABELS: dict[str, str] = {
    EXCEPTION_DISCREPANCY: "Cross-document conflict",
    EXCEPTION_MISSING_DOCUMENT: "Missing document",
    EXCEPTION_UNEXTRACTABLE: "Unreadable document",
    EXCEPTION_AUDIT_PENDING: "Audit not run",
}

#: Findings whose message is "this document was never filed". They carry the
#: values of the documents that *did* state the field, which is exactly why they
#: must never be dressed up as a conflict: there is no second source to accept,
#: the repair is to file the document.
PAPERWORK_FINDING_CODES: frozenset[str] = frozenset(
    {
        FindingCode.MISSING_DOCUMENT.value,
        FindingCode.MISSING_TRANSPORT_DOCUMENT.value,
    }
)

EXCEPTION_ORDER: tuple[str, ...] = (
    EXCEPTION_DISCREPANCY,
    EXCEPTION_MISSING_DOCUMENT,
    EXCEPTION_UNEXTRACTABLE,
    EXCEPTION_AUDIT_PENDING,
)

SORTS: tuple[str, ...] = ("money_at_risk", "free_days", "customer_tier")
DEFAULT_SORT = "money_at_risk"

#: A tier ranks before B, B before C, and an unranked client comes last: "not
#: ranked" is missing information, not the least valuable customer.
TIER_ORDER: dict[str, int] = {"A": 0, "B": 1, "C": 2}
UNRANKED = 3

DEMURRAGE_CURRENCY = "KES"

# Delivered files leave the queue; everything before gate-out is still work.
ACTIVE_STAGES: tuple[str, ...] = tuple(
    stage for stage in STAGE_ORDER if stage != ClearanceStage.GATE_OUT
)


def _money(amount: Decimal) -> Decimal:
    return amount.quantize(Decimal("0.01"))


def _as_decimal(raw: Any) -> Decimal | None:
    if raw is None:
        return None
    try:
        return Decimal(str(raw))
    except (InvalidOperation, ValueError):
        return None


@dataclass(frozen=True)
class MoneyAtRisk:
    """The two components of exposure, and whether they can be added up."""

    duty: Decimal | None
    duty_currency: str | None
    demurrage: Decimal | None
    total: Decimal | None
    currency: str | None
    unpriced: bool


@dataclass(frozen=True)
class ExceptionRow:
    """One unresolved exception, as the queue sees it."""

    exception_key: str
    exception_type: str
    exception_label: str
    detail: str
    shipment_id: int
    shipment_ref: str
    importer: str
    customer_tier: str | None
    field_name: str | None
    documents: tuple[str, ...]
    values: dict[str, str]
    resolvable: bool
    money_at_risk: Decimal | None
    money_at_risk_currency: str | None
    money_at_risk_unpriced: bool
    duty_at_risk: Decimal | None
    demurrage_at_risk: Decimal | None
    free_days_remaining: int | None
    days_overdue: int
    blocked: bool
    recommended_action: Recommendation | None

    @property
    def recommendation_confidence(self) -> Decimal | None:
        return self.recommended_action.confidence if self.recommended_action else None


@dataclass(frozen=True)
class QueueFilters:
    """The four priority filters, parsed once so a bad value is a 400."""

    min_money_at_risk: Decimal | None = None
    max_free_days: int | None = None
    blocked_only: bool = False
    customer_tier: str = ""

    @classmethod
    def parse(cls, params: Any) -> QueueFilters:
        raw_money = str(params.get("min_money_at_risk", "") or "").strip()
        raw_free = str(params.get("max_free_days", "") or "").strip()
        raw_blocked = str(params.get("blocked_only", "") or "").strip().lower()
        raw_tier = str(params.get("customer_tier", "") or "").strip().upper()

        min_money: Decimal | None = None
        if raw_money:
            min_money = _as_decimal(raw_money)
            if min_money is None or min_money < 0:
                raise ValidationError(
                    {"min_money_at_risk": "min_money_at_risk must be a non-negative amount."}
                )

        max_free: int | None = None
        if raw_free:
            try:
                max_free = int(raw_free)
            except ValueError as error:
                raise ValidationError(
                    {"max_free_days": "max_free_days must be a whole number of days."}
                ) from error
            # A negative ceiling is meaningful: remaining days go negative once
            # free time has expired, and "≤ 2" must still include an overdue file.

        if raw_blocked and raw_blocked not in {"true", "false", "1", "0"}:
            raise ValidationError({"blocked_only": "blocked_only must be true or false."})

        if raw_tier and raw_tier not in TIER_ORDER:
            raise ValidationError({"customer_tier": "customer_tier must be one of: A, B, C"})

        return cls(
            min_money_at_risk=min_money,
            max_free_days=max_free,
            blocked_only=raw_blocked in {"true", "1"},
            customer_tier=raw_tier,
        )

    def apply(self, rows: list[ExceptionRow]) -> list[ExceptionRow]:
        # A money filter is a claim about KES: a USD exposure is not comparable
        # to a shilling threshold, so it is excluded rather than converted.
        if self.min_money_at_risk is not None:
            rows = [
                row
                for row in rows
                if row.money_at_risk is not None
                and row.money_at_risk_currency == DEMURRAGE_CURRENCY
                and row.money_at_risk >= self.min_money_at_risk
            ]
        if self.max_free_days is not None:
            rows = [
                row
                for row in rows
                if row.free_days_remaining is not None
                and row.free_days_remaining <= self.max_free_days
            ]
        if self.blocked_only:
            rows = [row for row in rows if row.blocked]
        if self.customer_tier:
            rows = [row for row in rows if row.customer_tier == self.customer_tier]
        return rows


def parse_sort(params: Any) -> str:
    sort = str(params.get("sort", DEFAULT_SORT) or DEFAULT_SORT).strip()
    if sort not in SORTS:
        raise ValidationError({"sort": f"sort must be one of: {', '.join(SORTS)}"})
    return sort


def money_at_risk(
    shipment: Shipment,
    *,
    unresolved_discrepancies: int,
    days_overdue: int,
) -> MoneyAtRisk:
    """Duty exposure plus demurrage, priced only as far as the file allows."""
    duty: Decimal | None = None
    duty_currency: str | None = None
    unpriced = False

    if unresolved_discrepancies > 0:
        try:
            valuation = shipment.landed_cost_valuation
        except ObjectDoesNotExist:
            valuation = None
        totals = (valuation.totals or {}) if valuation is not None else {}
        kes = totals.get("kes") if isinstance(totals, dict) else None
        if isinstance(kes, dict) and _as_decimal(kes.get("total")) is not None:
            duty = _as_decimal(kes.get("total"))
            duty_currency = DEMURRAGE_CURRENCY
        elif _as_decimal(totals.get("total")) is not None:
            duty = _as_decimal(totals.get("total"))
            duty_currency = (valuation.currency if valuation else "") or None
        else:
            # Conflicts with no valuation on file: unknown, never zero.
            unpriced = True
        if duty is not None:
            duty = _money(duty * unresolved_discrepancies)

    demurrage: Decimal | None = None
    if days_overdue > 0 and shipment.daily_demurrage_rate is not None:
        demurrage = _money(shipment.daily_demurrage_rate * days_overdue)

    total: Decimal | None = None
    currency: str | None = None
    if duty is not None and demurrage is not None:
        if duty_currency == DEMURRAGE_CURRENCY:
            total, currency = _money(duty + demurrage), DEMURRAGE_CURRENCY
        else:
            # Dollars and shillings do not add up; report the parts instead.
            unpriced = True
    elif duty is not None:
        total, currency = duty, duty_currency
    elif demurrage is not None:
        total, currency = demurrage, DEMURRAGE_CURRENCY

    return MoneyAtRisk(
        duty=duty,
        duty_currency=duty_currency,
        demurrage=demurrage,
        total=total,
        currency=currency,
        unpriced=unpriced,
    )


def _is_paperwork(finding: dict[str, Any]) -> bool:
    """True when the finding means "a required document was never filed"."""
    return str(finding.get("code") or "") in PAPERWORK_FINDING_CODES


def rows_for_shipment(
    shipment: Shipment,
    triage: ShipmentTriage,
    *,
    check_run: Any,
    tier: str | None,
) -> list[ExceptionRow]:
    """One row per unresolved exception on this file."""
    payload = shipment_status_payload(shipment, check_run)
    unresolved = [item for item in payload["discrepancies"] if item["unresolved"]]
    conflicts = [item for item in unresolved if not _is_paperwork(item)]
    paperwork = [item for item in unresolved if _is_paperwork(item)]
    missing = [item for item in payload["missing_document_checklist"] if item["missing"]]
    unextractable = list(payload["unextractable_documents"])

    free = triage.free_days
    free_days_remaining = free.free_days_remaining if free else None
    days_overdue = free.days_overdue if free else 0
    money = money_at_risk(
        shipment,
        # Only real conflicts multiply the exposure: a missing document carries
        # no disputed value, and the checklist row already reports it once.
        unresolved_discrepancies=len(conflicts),
        days_overdue=days_overdue,
    )
    blocked = not payload["ready_for_lodgement"]

    def make(
        *,
        key: str,
        exception_type: str,
        detail: str,
        field_name: str | None = None,
        documents: tuple[str, ...] = (),
        values: dict[str, str] | None = None,
        resolvable: bool = False,
        recommendation: Recommendation | None = None,
    ) -> ExceptionRow:
        return ExceptionRow(
            exception_key=key,
            exception_type=exception_type,
            exception_label=EXCEPTION_LABELS[exception_type],
            detail=detail,
            shipment_id=shipment.pk,
            shipment_ref=shipment.reference,
            importer=shipment.importer_name,
            customer_tier=tier,
            field_name=field_name,
            documents=documents,
            values=values or {},
            resolvable=resolvable,
            money_at_risk=money.total,
            money_at_risk_currency=money.currency,
            money_at_risk_unpriced=money.unpriced,
            duty_at_risk=money.duty,
            demurrage_at_risk=money.demurrage,
            free_days_remaining=free_days_remaining,
            days_overdue=days_overdue,
            blocked=blocked,
            recommended_action=recommendation,
        )

    rows: list[ExceptionRow] = []

    if check_run is None:
        rows.append(
            make(
                key=EXCEPTION_AUDIT_PENDING,
                exception_type=EXCEPTION_AUDIT_PENDING,
                detail="No document audit has run, so nothing has been compared yet.",
            )
        )
        return rows

    for finding in conflicts:
        # Only a finding the reviewer may actually settle gets an action; the
        # rest are repairs, and a recommendation there would be an offer the
        # resolution service has to refuse.
        recommendation = (
            recommend_for_finding(finding) if is_resolvable(finding.get("code")) else None
        )
        values = {
            str(document): str(value) for document, value in (finding.get("values") or {}).items()
        }
        detail = str(finding.get("message") or "").strip() or (
            f"{finding.get('field_name') or 'field'} disagrees across the packet"
        )
        rows.append(
            make(
                key=str(finding["finding_key"]),
                exception_type=EXCEPTION_DISCREPANCY,
                detail=detail,
                field_name=str(finding.get("field_name") or "") or None,
                documents=tuple(str(document) for document in finding.get("documents") or []),
                values=values,
                resolvable=bool(finding.get("resolvable")),
                recommendation=recommendation,
            )
        )

    # The checklist is the authoritative list of unfiled paperwork; findings add
    # a field-level message for the same absence, so they are folded into it
    # rather than reported a second time (once per field, in the old shape).
    missing_types = {str(item["document_type"]) for item in missing}
    for finding in paperwork:
        for document_type in finding.get("documents") or []:
            if str(document_type) not in missing_types:
                missing_types.add(str(document_type))
                missing.append({"document_type": str(document_type)})

    for item in missing:
        document_type = str(item["document_type"])
        rows.append(
            make(
                key=f"missing_document:{document_type}",
                exception_type=EXCEPTION_MISSING_DOCUMENT,
                detail=f"{document_type_label(document_type)} has not been filed.",
                documents=(document_type,),
            )
        )

    for document_type in unextractable:
        label = document_type_label(str(document_type))
        rows.append(
            make(
                key=f"unextractable:{document_type}",
                exception_type=EXCEPTION_UNEXTRACTABLE,
                detail=f"{label} was filed but could not be read.",
                documents=(str(document_type),),
            )
        )

    return rows


def latest_check_run(shipment: Shipment) -> Any:
    """The newest current check run, using the prefetched relation when it is there."""
    runs = [run for run in shipment.check_runs.all() if not run.stale]
    if not runs:
        return None
    return max(runs, key=lambda run: (run.checked_at, run.pk))


def tier_of(shipment: Shipment) -> str | None:
    """The importer's tier, or None when nobody has ranked the client."""
    client = shipment.importer_client
    if client is None:
        return None
    return client.tier or None


def build_exceptions(shipments, *, today: date | None = None) -> list[ExceptionRow]:
    """Every unresolved exception in the workspace, in the default order."""
    rows: list[ExceptionRow] = []
    for shipment in shipments:
        triage = triage_shipment(shipment, today=today)
        rows.extend(
            rows_for_shipment(
                shipment,
                triage,
                check_run=latest_check_run(shipment),
                tier=tier_of(shipment),
            )
        )
    return sort_rows(rows, DEFAULT_SORT)


def _money_key(row: ExceptionRow) -> tuple[int, Decimal]:
    """Descending money, with unpriced rows after every priced one."""
    if row.money_at_risk is None:
        return (0, Decimal("0"))
    return (1, row.money_at_risk)


def sort_rows(rows: list[ExceptionRow], sort: str) -> list[ExceptionRow]:
    """Order the queue, always with a stable tie-break."""
    if sort == "free_days":
        return sorted(
            rows,
            key=lambda row: (
                row.free_days_remaining is None,
                row.free_days_remaining if row.free_days_remaining is not None else 0,
                -_money_key(row)[1],
                row.exception_key,
            ),
        )
    if sort == "customer_tier":
        return sorted(
            rows,
            key=lambda row: (
                TIER_ORDER.get(row.customer_tier or "", UNRANKED),
                -_money_key(row)[1],
                row.exception_key,
            ),
        )
    # money_at_risk (default): biggest exposure first, then the file closest to
    # storage charges, then the key so two clerks see the same list.
    return sorted(
        rows,
        key=lambda row: (
            -_money_key(row)[1],
            -_money_key(row)[0],
            row.free_days_remaining if row.free_days_remaining is not None else 10**6,
            row.exception_key,
        ),
    )


def summarise(rows: list[ExceptionRow]) -> dict[str, Any]:
    """Header counts and the exposure the rates actually price."""
    by_type = {exception: 0 for exception in EXCEPTION_ORDER}
    for row in rows:
        by_type[row.exception_type] = by_type.get(row.exception_type, 0) + 1

    exposure = Decimal("0")
    priced = 0
    for row in rows:
        if row.money_at_risk is None or row.money_at_risk_currency != DEMURRAGE_CURRENCY:
            continue
        exposure += row.money_at_risk
        priced += 1

    return {
        "total": len(rows),
        "by_type": by_type,
        "blocked": sum(1 for row in rows if row.blocked),
        "tier_a": sum(1 for row in rows if row.customer_tier == "A"),
        "with_recommendation": sum(1 for row in rows if row.recommended_action is not None),
        "unpriced": sum(1 for row in rows if row.money_at_risk_unpriced),
        "priced_rows": priced,
        # A string: this dict bypasses the serializer that would coerce the
        # Decimal, and a float here would put 3750.0 where the contract says
        # 3750.00.
        "exposure": {
            "currency": DEMURRAGE_CURRENCY,
            "amount": format(_money(exposure), "f"),
        },
    }
