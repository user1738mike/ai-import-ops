"""Unit tests for the triage primitive: free days, buckets, and readiness."""

from datetime import date, timedelta

import pytest

from apps.shipments.services.triage import (
    DEMURRAGE_RISK_THRESHOLD_DAYS,
    FREE_DAY_DEFAULTS,
    free_days_allowed,
    free_days_state,
    summarise,
    triage_shipment,
)


class _Stub:
    """The three shipment attributes free-day maths reads."""

    def __init__(self, ata_date=None, free_days_allowed=None, transport_mode="sea", port=""):
        self.ata_date = ata_date
        self.free_days_allowed = free_days_allowed
        self.transport_mode = transport_mode
        self.port_of_discharge = port


def test_free_day_defaults_are_the_statutory_ones():
    assert FREE_DAY_DEFAULTS[("sea", "KEMBA")] == 4
    assert FREE_DAY_DEFAULTS[("air", "KENBO")] == 2
    assert free_days_allowed(_Stub(transport_mode="sea", port="KEMBA")) == 4
    assert free_days_allowed(_Stub(transport_mode="air", port="KENBO")) == 2


def test_explicit_free_days_beat_the_route_default():
    assert free_days_allowed(_Stub(free_days_allowed=7, transport_mode="sea", port="KEMBA")) == 7


def test_unknown_route_has_no_assumed_allowance():
    assert free_days_allowed(_Stub(transport_mode="road", port="KEMBA")) is None


def test_without_an_ata_the_clock_has_not_started():
    state = free_days_state(_Stub())
    assert state.status == "awaiting_ata"
    assert state.days_overdue == 0
    assert state.free_days_remaining is None


def test_boundaries_of_the_free_day_window():
    today = date.today()

    healthy = free_days_state(_Stub(ata_date=today, free_days_allowed=4))
    assert (healthy.free_days_remaining, healthy.days_overdue, healthy.status) == (4, 0, "healthy")

    tight = free_days_state(_Stub(ata_date=today - timedelta(days=3), free_days_allowed=4))
    assert (tight.free_days_remaining, tight.days_overdue, tight.status) == (1, 0, "tight")

    last_day = free_days_state(_Stub(ata_date=today - timedelta(days=4), free_days_allowed=4))
    assert (last_day.free_days_remaining, last_day.days_overdue, last_day.status) == (
        0,
        0,
        "tight",
    )

    overdue = free_days_state(_Stub(ata_date=today - timedelta(days=5), free_days_allowed=4))
    assert (overdue.free_days_remaining, overdue.days_overdue, overdue.status) == (-1, 1, "overdue")


@pytest.mark.django_db
def test_triage_of_an_empty_shipment_is_not_ready():
    from apps.shipments.models import Shipment

    shipment = Shipment.objects.create(reference="SHP-TRIAGE-EMPTY", importer_name="Nairobi")
    triage = triage_shipment(shipment)

    assert triage.has_check is False
    assert triage.missing_paperwork is True
    assert triage.ready_to_lodge is False
    assert triage.demurrage_risk is False
    assert triage.free_days.status == "awaiting_ata"


@pytest.mark.django_db
def test_demurrage_risk_trips_at_the_threshold():
    from apps.shipments.models import Shipment

    today = date.today()
    at_limit = Shipment.objects.create(
        reference="SHP-TRIAGE-LIMIT",
        importer_name="Nairobi",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=today - timedelta(days=4 - DEMURRAGE_RISK_THRESHOLD_DAYS),
    )
    clear = Shipment.objects.create(
        reference="SHP-TRIAGE-CLEAR",
        importer_name="Nairobi",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=today,
    )

    assert triage_shipment(at_limit).demurrage_risk is True
    assert triage_shipment(clear).demurrage_risk is False


@pytest.mark.django_db
def test_summary_counts_one_shipment_per_bucket():
    from django.contrib.auth import get_user_model

    from apps.documents.tests.support import build_bundle, create_document
    from apps.shipments.models import Shipment
    from apps.shipments.services.orchestration import run_check_for_shipment

    user = get_user_model().objects.create_user(username="triage-summary", password="x")
    today = date.today()

    def make(reference, **kwargs):
        return Shipment.objects.create(
            reference=reference,
            importer_name="Nairobi",
            transport_mode="sea",
            port_of_discharge="KEMBA",
            created_by=user,
            **kwargs,
        )

    nodocs = make("SHP-SUM-NODOCS")

    mismatched = make("SHP-SUM-MISMATCH")
    build_bundle(mismatched, {"export_declaration": {"value": "101.00"}})
    run_check_for_shipment(mismatched)

    overdue = make("SHP-SUM-OVERDUE", ata_date=today - timedelta(days=9))
    build_bundle(overdue)
    run_check_for_shipment(overdue)

    ready = make("SHP-SUM-READY", ata_date=today)
    build_bundle(ready)
    create_document(ready, "export_declaration", {"value": "100.00"})
    run_check_for_shipment(ready)

    summary = summarise([nodocs, mismatched, overdue, ready])
    assert summary.all_active == 4
    assert summary.missing_paperwork == 1
    assert summary.data_mismatches == 1
    assert summary.demurrage_risk == 1
    assert summary.ready_to_lodge == 1
