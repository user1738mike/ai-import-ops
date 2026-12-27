"""Cycle usage and fees, computed only from what the workspace actually holds.

There is no pricing default in this module. ``Workspace.plan_config`` is either
populated by the operator — subscription amount, per-shipment amount, currency —
or the response says pricing is not configured and every fee field is null.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from django.utils import timezone

from apps.accounts.models import Workspace
from apps.shipments.models import Shipment
from apps.shipments.services.triage import triage_shipment

PRICING_KEYS = ("subscription_amount", "per_shipment_amount")


def _amount(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value))
    except (ArithmeticError, ValueError):
        return None


def plan_payload(workspace: Workspace | None) -> dict[str, Any]:
    config = (workspace.plan_config if workspace else None) or {}
    subscription = _amount(config.get("subscription_amount"))
    per_shipment = _amount(config.get("per_shipment_amount"))
    configured = subscription is not None or per_shipment is not None
    tier = config.get("tier") or config.get("plan") or ""
    return {
        "configured": configured,
        "tier": str(tier) if tier else None,
        "label": (
            str(tier)
            if tier
            else ("Plan pricing not configured" if not configured else "Configured plan")
        ),
        "subscription_amount": subscription,
        "per_shipment_amount": per_shipment,
        "currency": (config.get("currency") or "") or None,
        "cycle_day": config.get("cycle_day"),
    }


def cycle_window(today: date | None = None) -> tuple[date, date]:
    """The current calendar month, in the project's local timezone."""
    today = today or timezone.localdate()
    start = today.replace(day=1)
    next_month = (start + timedelta(days=32)).replace(day=1)
    return start, next_month - timedelta(days=1)


def _cycle_bounds(start: date, end: date) -> tuple[datetime, datetime]:
    current = timezone.get_current_timezone()
    return (
        timezone.make_aware(datetime.combine(start, time.min), current),
        timezone.make_aware(datetime.combine(end + timedelta(days=1), time.min), current),
    )


def _compliance_status(shipment: Shipment) -> str:
    triage = triage_shipment(shipment)
    if not triage.has_check:
        return "not_audited"
    if triage.ready_to_lodge:
        return "ready"
    return "blocked"


def usage_payload(
    *,
    workspace: Workspace | None,
    shipments,
    today: date | None = None,
) -> dict[str, Any]:
    plan = plan_payload(workspace)
    start, end = cycle_window(today)
    cycle_start, cycle_end = _cycle_bounds(start, end)
    previous_end = start - timedelta(days=1)
    previous_start = previous_end.replace(day=1)
    previous_cycle_start, previous_cycle_end = _cycle_bounds(previous_start, previous_end)

    rows = []
    previous_processed = 0
    for shipment in shipments:
        if previous_cycle_start <= shipment.created_at < previous_cycle_end:
            previous_processed += 1
        in_cycle = cycle_start <= shipment.created_at < cycle_end
        if not in_cycle:
            continue
        billing_status = (
            "unconfigured"
            if not plan["configured"]
            else "per_shipment" if plan["per_shipment_amount"] is not None else "included"
        )
        rows.append(
            {
                "id": shipment.pk,
                "reference": shipment.reference,
                "importer_name": shipment.importer_name,
                "processed_at": shipment.created_at,
                "documents_audited": shipment.documents.count(),
                "compliance_status": _compliance_status(shipment),
                "billing_status": billing_status,
            }
        )
    rows.sort(key=lambda row: row["processed_at"], reverse=True)

    fee_total: Decimal | None = None
    if plan["configured"]:
        fee_total = Decimal("0")
        if plan["subscription_amount"] is not None:
            fee_total += plan["subscription_amount"]
        if plan["per_shipment_amount"] is not None:
            fee_total += plan["per_shipment_amount"] * len(rows)

    return {
        "workspace": (
            {"id": workspace.pk, "name": workspace.name} if workspace is not None else None
        ),
        "plan": {
            **plan,
            "subscription_amount": (
                str(plan["subscription_amount"])
                if plan["subscription_amount"] is not None
                else None
            ),
            "per_shipment_amount": (
                str(plan["per_shipment_amount"])
                if plan["per_shipment_amount"] is not None
                else None
            ),
        },
        "cycle": {
            "start": start,
            "end": end,
            "processed_shipments": len(rows),
        },
        "fee": {
            "configured": plan["configured"],
            "total": str(fee_total) if fee_total is not None else None,
            "currency": plan["currency"],
            "message": (
                "" if plan["configured"] else "Pricing not configured in workspace settings."
            ),
        },
        "comparison": {
            "previous_cycle": {
                "start": previous_start,
                "end": previous_end,
                "processed_shipments": previous_processed,
            },
            "delta": len(rows) - previous_processed,
        },
        "shipments": rows,
    }
