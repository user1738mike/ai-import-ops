"""The queue's ordering: money first, then the clock, then the paperwork."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest

from apps.shipments.models import Shipment
from apps.shipments.services.queue import (
    READY_BONUS,
    URGENCY_BLOCKED,
    URGENCY_DEMURRAGE,
    URGENCY_IN_FLIGHT,
    URGENCY_OVERDUE,
    URGENCY_READY,
    build_queue,
    demurrage_accrual,
    priority_score,
    summarise,
    urgency_for,
)
from apps.shipments.services.triage import ShipmentTriage, free_days_state

TODAY = date(2026, 12, 27)


def shipment(**overrides) -> Shipment:
    defaults = {
        "reference": "SHP-2026-0500",
        "importer_name": "Nairobi Retail Ltd",
        "transport_mode": "sea",
        "port_of_discharge": "KEMBA",
        "ata_date": TODAY,
        "free_days_allowed": 4,
        "clearance_stage": "packet_received",
    }
    defaults.update(overrides)
    return Shipment(**defaults)


def triage_for(instance: Shipment, **overrides) -> ShipmentTriage:
    """A triage state for an unsaved shipment: the clock is all these tests need."""
    state = ShipmentTriage(has_check=True, free_days=free_days_state(instance, today=TODAY))
    for key, value in overrides.items():
        setattr(state, key, value)
    return state


# --- free-day state and the money it implies --------------------------------


def test_free_time_is_counted_from_the_ata_and_the_lane_allowance():
    state = free_days_state(shipment(ata_date=TODAY - timedelta(days=2)), today=TODAY)

    assert state.free_days_allowed == 4
    assert state.free_days_remaining == 2
    assert state.days_overdue == 0
    assert state.status == "tight"


def test_the_last_free_day_is_remaining_zero_not_a_day_late():
    state = free_days_state(shipment(ata_date=TODAY - timedelta(days=4)), today=TODAY)

    assert state.free_days_remaining == 0
    assert state.days_overdue == 0
    assert state.demurrage_risk is True


def test_overdue_days_are_positive_and_measured():
    state = free_days_state(shipment(ata_date=TODAY - timedelta(days=7)), today=TODAY)

    assert state.days_overdue == 3
    assert state.status == "overdue"
    assert state.free_days_remaining == -3


def test_demurrage_money_needs_an_explicit_rate():
    late = shipment(ata_date=TODAY - timedelta(days=7))
    state = triage_for(late)

    assert demurrage_accrual(late, state) is None

    priced = shipment(ata_date=TODAY - timedelta(days=7), daily_demurrage_rate=Decimal("1250.00"))
    assert demurrage_accrual(priced, triage_for(priced)) == Decimal("3750.00")


def test_a_shipment_inside_its_free_days_accrues_nothing():
    early = shipment(ata_date=TODAY, daily_demurrage_rate=Decimal("1250.00"))

    assert demurrage_accrual(early, triage_for(early)) is None


# --- urgency bands ----------------------------------------------------------


def test_urgency_names_the_reason_the_row_is_here():
    assert (
        urgency_for(
            ShipmentTriage(
                has_check=True,
                free_days=free_days_state(
                    shipment(ata_date=TODAY - timedelta(days=9)), today=TODAY
                ),
            )
        )
        == URGENCY_OVERDUE
    )
    assert (
        urgency_for(
            ShipmentTriage(
                has_check=True,
                free_days=free_days_state(
                    shipment(ata_date=TODAY - timedelta(days=3)), today=TODAY
                ),
            )
        )
        == URGENCY_DEMURRAGE
    )
    assert (
        urgency_for(ShipmentTriage(has_check=True, missing_document_types=["packing_list"]))
        == URGENCY_BLOCKED
    )
    assert urgency_for(ShipmentTriage(has_check=True, ready_to_lodge=True)) == URGENCY_READY
    assert urgency_for(ShipmentTriage(has_check=True)) == URGENCY_IN_FLIGHT


def test_a_packet_that_was_never_audited_is_blocked_not_normal():
    assert urgency_for(ShipmentTriage(has_check=False)) == URGENCY_BLOCKED


# --- scoring ----------------------------------------------------------------


def test_overdue_days_outrank_everything_short_of_a_ready_packet():
    overdue = ShipmentTriage(
        has_check=True,
        free_days=free_days_state(shipment(ata_date=TODAY - timedelta(days=6)), today=TODAY),
    )
    blocked = ShipmentTriage(has_check=True, missing_document_types=["packing_list"])

    overdue_score, overdue_reasons = priority_score(overdue)
    blocked_score, _ = priority_score(blocked)

    assert overdue_score > blocked_score
    assert "storage is charging" in overdue_reasons[0]


def test_the_countdown_rises_as_the_free_days_run_out():
    def score(days_ago: int) -> int:
        state = free_days_state(shipment(ata_date=TODAY - timedelta(days=days_ago)), today=TODAY)
        return priority_score(ShipmentTriage(has_check=True, free_days=state))[0]

    # 4 days allowed: 3, 2, 1 and 0 days remain at ages 1, 2, 3 and 4.
    assert score(1) < score(2) < score(3) < score(4)


def test_overdue_weight_is_capped_so_one_abandoned_file_cannot_bury_the_list():
    def score(days_over: int) -> int:
        state = free_days_state(
            shipment(ata_date=TODAY - timedelta(days=4 + days_over)), today=TODAY
        )
        return priority_score(ShipmentTriage(has_check=True, free_days=state))[0]

    assert score(20) == score(40)


def test_ready_gets_a_lift_and_says_why():
    score, reasons = priority_score(ShipmentTriage(has_check=True, ready_to_lodge=True))

    assert score == READY_BONUS
    assert reasons == ["Packet is complete — nothing blocks lodgement"]


def test_reasons_are_ordered_by_their_own_weight():
    state = ShipmentTriage(
        has_check=False,
        missing_document_types=["packing_list", "bill_of_lading"],
        unresolved_count=3,
    )

    _score, reasons = priority_score(state)

    assert "No document audit has run yet" in reasons[0]
    assert reasons[-1].endswith("mandatory document(s) missing")


# --- the list ---------------------------------------------------------------


@pytest.mark.django_db
def test_the_queue_is_ordered_by_score_then_reference():
    Joburg = Shipment.objects.create(
        reference="SHP-2026-0002",
        importer_name="Mombasa Imports Ltd",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=TODAY - timedelta(days=9),
        free_days_allowed=4,
    )
    calm = Shipment.objects.create(
        reference="SHP-2026-0001",
        importer_name="Nairobi Retail Ltd",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=TODAY,
        free_days_allowed=4,
    )
    tied_a = Shipment.objects.create(
        reference="SHP-2026-0003",
        importer_name="Kisumu Traders",
        transport_mode="air",
        port_of_discharge="KENBO",
        ata_date=TODAY - timedelta(days=2),
        free_days_allowed=2,
    )
    tied_b = Shipment.objects.create(
        reference="SHP-2026-0004",
        importer_name="Eldoret Hardware",
        transport_mode="air",
        port_of_discharge="KENBO",
        ata_date=TODAY - timedelta(days=2),
        free_days_allowed=2,
    )
    delivered = Shipment.objects.create(
        reference="SHP-2026-0005",
        importer_name="Nakuru Foods",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=TODAY - timedelta(days=30),
        free_days_allowed=4,
        clearance_stage="gate_out",
    )

    from apps.shipments.services.queue import active_shipments

    rows = build_queue(active_shipments(Shipment.objects.all()), today=TODAY)

    references = [row.reference for row in rows]
    assert references[0] == Joburg.reference
    assert references[-1] == calm.reference
    # Equal scores fall back to the reference, not to insert order.
    assert references.index(tied_a.reference) < references.index(tied_b.reference)
    # A delivered file is not work.
    assert delivered.reference not in references


@pytest.mark.django_db
def test_summary_prices_only_what_a_rate_can_price():
    priced = Shipment.objects.create(
        reference="SHP-2026-0010",
        importer_name="Nairobi Retail Ltd",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=TODAY - timedelta(days=7),
        free_days_allowed=4,
        daily_demurrage_rate=Decimal("1250.00"),
    )
    unpriced = Shipment.objects.create(
        reference="SHP-2026-0011",
        importer_name="Mombasa Imports Ltd",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=TODAY - timedelta(days=7),
        free_days_allowed=4,
    )

    from apps.shipments.services.queue import active_shipments

    rows = build_queue(active_shipments(Shipment.objects.all()), today=TODAY)
    summary = summarise(rows)

    assert summary["total"] == 2
    assert summary["by_urgency"][URGENCY_OVERDUE] == 2
    # A string, not a Decimal: the envelope is serialized raw, so a Decimal
    # would reach the browser as the float 3750.0.
    assert summary["exposure"] == [{"currency": "KES", "amount": "3750.00"}]
    # The unpriced file is reported as unpriced, never priced at zero.
    assert summary["unpriced_overdue"] == 1
    assert priced.reference in [row.reference for row in rows]
    assert unpriced.reference in [row.reference for row in rows]
