"""Unit tests for shipment schemas and the milestone state machine."""

from datetime import datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError

from apps.shipments.schemas import (
    ALLOWED_TRANSITIONS,
    DEFAULT_FREE_DAYS_BY_ROUTE,
    INCOTERMS,
    MILESTONE_ORDER,
    ClearanceStage,
    Milestone,
    MilestoneEntry,
    Shipment,
    TransportMode,
    validate_milestone_sequence,
)

PARTY = {"name": "Acme Traders Ltd", "country": "KE"}


def _shipment(**overrides):
    data = {
        "shipment_reference": "SHP-2026-0001",
        "clearing_file_number": "CF-2026-0001",
        "incoterm": "FOB",
        "transport_mode": "sea",
        "port_of_loading": "CNSHA",
        "port_of_discharge": "KEMBA",
        "vessel_or_flight": "MV Example",
        "shipper": PARTY,
        "consignee": {"name": "Nairobi Retail Ltd", "country": "KE"},
        "declared_value": Decimal("31000.00"),
        "declared_currency": "USD",
        "events": [],
    }
    data.update(overrides)
    return data


def _entries(*pairs):
    return [MilestoneEntry(milestone=Milestone(code), occurred_at=when) for code, when in pairs]


class TestShipmentFields:
    def test_valid_shipment_parses(self):
        shipment = Shipment(**_shipment())
        assert shipment.incoterm == "FOB"
        assert shipment.transport_mode is TransportMode.SEA
        assert shipment.port_of_discharge == "KEMBA"

    def test_unknown_incoterm_rejected(self):
        with pytest.raises(ValidationError):
            Shipment(**_shipment(incoterm="XYZ"))

    def test_incoterm_normalised_to_upper(self):
        assert Shipment(**_shipment(incoterm="cif")).incoterm == "CIF"

    def test_locode_pattern_enforced(self):
        with pytest.raises(ValidationError):
            Shipment(**_shipment(port_of_loading="kEMBA"))
        with pytest.raises(ValidationError):
            Shipment(**_shipment(port_of_discharge="XX1"))

    def test_unknown_transport_mode_rejected(self):
        with pytest.raises(ValidationError):
            Shipment(**_shipment(transport_mode="spaceship"))

    def test_currency_pattern_enforced(self):
        with pytest.raises(ValidationError):
            Shipment(**_shipment(declared_currency="usd"))

    @pytest.mark.parametrize(
        ("transport_mode", "port_of_discharge", "expected_days"),
        [
            ("sea", "KEMBA", DEFAULT_FREE_DAYS_BY_ROUTE[(TransportMode.SEA, "KEMBA")]),
            ("air", "KENBO", DEFAULT_FREE_DAYS_BY_ROUTE[(TransportMode.AIR, "KENBO")]),
            ("sea", "USNYC", None),
            ("air", "KEMBA", None),
            ("road", "KEMBA", None),
            ("rail", "KENBO", None),
        ],
    )
    def test_free_days_default_by_arrival_route(
        self,
        transport_mode,
        port_of_discharge,
        expected_days,
    ):
        shipment = Shipment(
            **_shipment(
                transport_mode=transport_mode,
                port_of_discharge=port_of_discharge,
            )
        )
        assert shipment.free_days_allowed == expected_days

    def test_free_days_can_be_overridden_per_shipment(self):
        assert Shipment(**_shipment(free_days_allowed=7)).free_days_allowed == 7

    def test_negative_free_days_rejected(self):
        with pytest.raises(ValidationError):
            Shipment(**_shipment(free_days_allowed=-1))

    def test_demurrage_has_no_default_and_requires_cent_precision(self):
        shipment = Shipment(**_shipment())
        assert shipment.daily_demurrage_rate is None
        assert shipment.clearance_stage is ClearanceStage.PACKET_RECEIVED
        assert Shipment(
            **_shipment(daily_demurrage_rate=Decimal("1500.00"))
        ).daily_demurrage_rate == Decimal("1500.00")
        with pytest.raises(ValidationError, match="more than 2 decimal places"):
            Shipment(**_shipment(daily_demurrage_rate=Decimal("1500.001")))


class TestMilestoneStateMachine:
    def test_full_sequence_passes(self):
        base = datetime(2026, 8, 1, 8, 0, 0)
        entries = _entries(
            (Milestone.BOOKED.value, base),
            (Milestone.LOADED.value, datetime(2026, 8, 2, 8, 0, 0)),
            (Milestone.DEPARTED.value, datetime(2026, 8, 3, 8, 0, 0)),
            (Milestone.ARRIVED.value, datetime(2026, 8, 20, 8, 0, 0)),
            (Milestone.CLEARED.value, datetime(2026, 8, 25, 8, 0, 0)),
            (Milestone.DELIVERED.value, datetime(2026, 8, 27, 8, 0, 0)),
        )
        assert len(validate_milestone_sequence(entries)) == 6

    def test_skipped_transition_rejected(self):
        entries = _entries(
            (Milestone.BOOKED.value, datetime(2026, 8, 1)),
            (Milestone.ARRIVED.value, datetime(2026, 8, 20)),
        )
        with pytest.raises(ValueError, match="invalid milestone transition"):
            validate_milestone_sequence(entries)

    def test_backwards_timestamp_rejected(self):
        entries = _entries(
            (Milestone.LOADED.value, datetime(2026, 8, 2)),
            (Milestone.DEPARTED.value, datetime(2026, 8, 1)),
        )
        with pytest.raises(ValueError, match="timestamped before"):
            validate_milestone_sequence(entries)

    def test_repeated_milestone_is_allowed(self):
        entries = _entries(
            (Milestone.BOOKED.value, datetime(2026, 8, 1)),
            (Milestone.BOOKED.value, datetime(2026, 8, 1)),
        )
        assert len(validate_milestone_sequence(entries)) == 2

    def test_shipment_validates_events_inline(self):
        entries = _entries(
            (Milestone.BOOKED.value, datetime(2026, 8, 1)),
            (Milestone.ARRIVED.value, datetime(2026, 8, 20)),
        )
        with pytest.raises(ValidationError):
            Shipment(**_shipment(events=entries))

    def test_state_machine_constants(self):
        assert MILESTONE_ORDER[0] is Milestone.BOOKED
        assert MILESTONE_ORDER[-1] is Milestone.DELIVERED
        assert ALLOWED_TRANSITIONS[Milestone.DELIVERED] == set()
        assert "FOB" in INCOTERMS and "CIF" in INCOTERMS
