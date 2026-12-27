"""Milestone gates, stage advancement, and demurrage settings."""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.documents.tests.support import build_bundle
from apps.shipments.models import ClearanceEvent, ClearanceStage, Shipment


@pytest.fixture
def broker(db):
    return get_user_model().objects.create_user(username="milestone-broker", password="x")


@pytest.fixture
def client_for(broker):
    client = APIClient()
    client.force_authenticate(user=broker)
    return client


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(user, reference="SHP-MILE-0001", **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        created_by=user,
        **kwargs,
    )


def _check(client, shipment):
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response


def _advance(client, shipment, **payload):
    return client.post(
        reverse("shipment-stage", kwargs={"shipment_id": shipment.pk}),
        payload,
        format="json",
    )


@pytest.mark.django_db
def test_milestones_start_at_packet_received(client_for, broker):
    shipment = _shipment(broker)

    response = client_for.get(reverse("shipment-stage", kwargs={"shipment_id": shipment.pk}))

    assert response.status_code == 200
    body = response.data
    assert body["current_stage"] == ClearanceStage.PACKET_RECEIVED
    assert [stage["stage"] for stage in body["stages"]] == list(ClearanceStage.values)
    assert body["stages"][0]["status"] == "current"
    assert body["stages"][1]["status"] == "pending"
    assert body["next_stage"] == ClearanceStage.VERIFIED
    assert body["check"] is None
    # Filing the packet stamps one arrival event; nothing else is claimed.
    assert [row["stage"] for row in body["history"]] == [ClearanceStage.PACKET_RECEIVED]
    assert body["stages"][0]["occurred_at"] is not None


@pytest.mark.django_db
def test_cannot_leave_docs_verified_without_a_check(client_for, broker):
    shipment = _shipment(broker, clearance_stage=ClearanceStage.VERIFIED)

    response = _advance(client_for, shipment)

    assert response.status_code == 409
    assert [blocker["code"] for blocker in response.data["blockers"]] == ["no_check"]
    assert shipment.check_runs.count() == 0
    shipment.refresh_from_db()
    assert shipment.clearance_stage == ClearanceStage.VERIFIED


@pytest.mark.django_db
def test_blocked_advance_lists_missing_documents_and_discrepancies(client_for, broker):
    shipment = _shipment(broker, clearance_stage=ClearanceStage.VERIFIED)
    build_bundle(shipment, {"export_declaration": {"value": "101.00"}})
    _check(client_for, shipment)

    response = _advance(client_for, shipment)

    assert response.status_code == 409
    codes = [blocker["code"] for blocker in response.data["blockers"]]
    assert any(code.startswith("unresolved:mismatch") for code in codes)
    assert response.data["advanced"] is False


@pytest.mark.django_db
def test_clean_packet_advances_and_records_the_actor(client_for, broker):
    shipment = _shipment(broker, clearance_stage=ClearanceStage.VERIFIED)
    build_bundle(shipment)
    _check(client_for, shipment)

    response = _advance(client_for, shipment)

    assert response.status_code == 200, response.data
    assert response.data["advanced"] is True
    assert response.data["current_stage"] == ClearanceStage.ENTRY_LODGED
    shipment.refresh_from_db()
    assert shipment.clearance_stage == ClearanceStage.ENTRY_LODGED
    event = ClearanceEvent.objects.get(shipment=shipment, stage=ClearanceStage.ENTRY_LODGED)
    assert event.actor == broker
    assert response.data["history"][0]["stage"] == ClearanceStage.ENTRY_LODGED


@pytest.mark.django_db
def test_packet_received_transition_records_the_earlier_stages(client_for, broker):
    shipment = _shipment(broker)

    response = _advance(client_for, shipment)

    assert response.status_code == 200
    assert response.data["current_stage"] == ClearanceStage.VERIFIED
    assert set(
        ClearanceEvent.objects.filter(shipment=shipment).values_list("stage", flat=True)
    ) == {ClearanceStage.PACKET_RECEIVED, ClearanceStage.VERIFIED}


@pytest.mark.django_db
def test_stage_cannot_move_backwards_or_skip_naming_a_bad_stage(client_for, broker):
    shipment = _shipment(broker, clearance_stage=ClearanceStage.DUTIES_PAID)

    backwards = _advance(client_for, shipment, target_stage=ClearanceStage.VERIFIED)
    assert backwards.status_code == 400
    assert "later stage" in str(backwards.data)

    unknown = _advance(client_for, shipment, target_stage="teleported")
    assert unknown.status_code == 400


@pytest.mark.django_db
def test_final_stage_refuses_another_advance(client_for, broker):
    shipment = _shipment(broker, clearance_stage=ClearanceStage.GATE_OUT)

    response = _advance(client_for, shipment)

    assert response.status_code == 400
    assert "final stage" in str(response.data)


@pytest.mark.django_db
def test_demurrage_settings_default_to_the_lane(client_for, broker):
    shipment = _shipment(broker, ata_date=date.today() - timedelta(days=1))

    response = client_for.get(
        reverse("shipment-demurrage-settings", kwargs={"shipment_id": shipment.pk})
    )

    assert response.status_code == 200
    body = response.data
    assert body["free_days_allowed"] == 4
    assert body["free_days_remaining"] == 3
    assert body["status"] == "tight"
    assert body["demurrage_configured"] is False
    assert body["monetary_demurrage"] is None


@pytest.mark.django_db
def test_demurrage_settings_patch_updates_ata_and_free_days(client_for, broker):
    shipment = _shipment(broker)

    response = client_for.patch(
        reverse("shipment-demurrage-settings", kwargs={"shipment_id": shipment.pk}),
        {"ata_date": str(date.today() - timedelta(days=6)), "free_days_allowed": 5},
        format="json",
    )

    assert response.status_code == 200, response.data
    assert response.data["free_days_allowed"] == 5
    assert response.data["free_days_remaining"] == -1
    assert response.data["days_overdue"] == 1
    assert response.data["status"] == "overdue"
    shipment.refresh_from_db()
    assert shipment.free_days_allowed == 5


@pytest.mark.django_db
def test_monetary_demurrage_requires_an_explicit_rate(client_for, broker):
    shipment = _shipment(
        broker,
        ata_date=date.today() - timedelta(days=8),
        free_days_allowed=4,
    )

    without_rate = client_for.get(
        reverse("shipment-demurrage-settings", kwargs={"shipment_id": shipment.pk})
    ).data
    assert without_rate["monetary_demurrage"] is None
    assert "Not configured" in without_rate["notice"]

    priced = client_for.patch(
        reverse("shipment-demurrage-settings", kwargs={"shipment_id": shipment.pk}),
        {"daily_demurrage_rate": "12500.00"},
        format="json",
    )
    assert priced.status_code == 200, priced.data
    assert priced.data["demurrage_configured"] is True
    assert Decimal(priced.data["monetary_demurrage"]["amount"]) == Decimal("50000.00")
    assert priced.data["monetary_demurrage"]["days_overdue"] == 4


@pytest.mark.django_db
def test_milestones_are_tenant_scoped(client_for, broker):
    outsider = get_user_model().objects.create_user(username="milestone-outsider", password="x")
    other = _shipment(outsider, reference="SHP-MILE-FOREIGN")

    response = client_for.get(reverse("shipment-stage", kwargs={"shipment_id": other.pk}))

    assert response.status_code == 404
