"""GET /api/shipments/queue/ — the worklist a clerk actually works."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import UserProfile, Workspace, WorkspaceMembership
from apps.shipments.models import Shipment

TODAY = date.today()


@pytest.fixture
def workspace_owner(db):
    user = get_user_model().objects.create_user(username="queue-clerk", password="x")
    workspace = Workspace.objects.create(name="Coast Customs", created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=user, role=WorkspaceMembership.Role.OWNER
    )
    UserProfile.objects.create(user=user, company_name=workspace.name, default_workspace=workspace)
    return workspace, user


@pytest.fixture
def api_client(workspace_owner):
    _workspace, user = workspace_owner
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def make_shipment(workspace, user, **overrides) -> Shipment:
    defaults = {
        "reference": "SHP-2026-0700",
        "importer_name": "Nairobi Retail Ltd",
        "workspace": workspace,
        "created_by": user,
        "transport_mode": "sea",
        "port_of_discharge": "KEMBA",
        "ata_date": TODAY,
        "free_days_allowed": 4,
    }
    defaults.update(overrides)
    return Shipment.objects.create(**defaults)


@pytest.mark.django_db
def test_the_queue_returns_the_envelope_and_the_worklist_order(workspace_owner, api_client):
    workspace, user = workspace_owner
    late = make_shipment(
        workspace,
        user,
        reference="SHP-2026-0702",
        ata_date=TODAY - timedelta(days=9),
        daily_demurrage_rate=Decimal("1500.00"),
    )
    calm = make_shipment(workspace, user, reference="SHP-2026-0701", ata_date=TODAY)

    response = api_client.get(reverse("shipment-queue"))

    assert response.status_code == 200, response.data
    payload = response.data
    assert [row["reference"] for row in payload["rows"]] == [late.reference, calm.reference]
    assert payload["summary"]["total"] == 2
    assert payload["summary"]["exposure"] == [{"currency": "KES", "amount": "7500.00"}]
    assert payload["summary"]["by_urgency"]["overdue"] == 1
    assert payload["generated_at"]

    top = payload["rows"][0]
    assert top["urgency"] == "overdue"
    assert top["urgency_label"] == "Past free time"
    assert top["days_overdue"] == 5
    assert top["demurrage_amount"] == "7500.00"
    assert top["demurrage_currency"] == "KES"
    assert top["score"] > payload["rows"][1]["score"]
    assert any("storage is charging" in reason for reason in top["reasons"])


@pytest.mark.django_db
def test_a_delivered_shipment_is_not_work(workspace_owner, api_client):
    workspace, user = workspace_owner
    make_shipment(workspace, user, reference="SHP-2026-0710", clearance_stage="gate_out")

    response = api_client.get(reverse("shipment-queue"))

    assert response.data["rows"] == []
    assert response.data["summary"]["total"] == 0


@pytest.mark.django_db
def test_an_empty_queue_says_zero_without_inventing_exposure(api_client):
    response = api_client.get(reverse("shipment-queue"))

    assert response.status_code == 200
    assert response.data["rows"] == []
    assert response.data["summary"] == {
        "total": 0,
        "by_urgency": {
            "overdue": 0,
            "demurrage": 0,
            "blocked": 0,
            "ready": 0,
            "in_flight": 0,
        },
        "exposure": [],
        "unpriced_overdue": 0,
    }


@pytest.mark.django_db
def test_an_overdue_shipment_with_no_rate_is_reported_unpriced(workspace_owner, api_client):
    workspace, user = workspace_owner
    make_shipment(workspace, user, ata_date=TODAY - timedelta(days=8))

    summary = api_client.get(reverse("shipment-queue")).data["summary"]

    assert summary["exposure"] == []
    assert summary["unpriced_overdue"] == 1


@pytest.mark.django_db
def test_the_summary_counts_every_band_the_ui_offers(workspace_owner, api_client):
    workspace, user = workspace_owner
    make_shipment(
        workspace,
        user,
        reference="SHP-2026-0720",
        ata_date=TODAY - timedelta(days=9),
    )
    make_shipment(workspace, user, reference="SHP-2026-0721", ata_date=TODAY)

    response = api_client.get(reverse("shipment-queue"))

    # The UI bands this same list, so the counts it shows come from here and
    # cannot describe rows the client was never given.
    assert response.data["summary"]["by_urgency"]["overdue"] == 1
    assert response.data["summary"]["by_urgency"]["blocked"] == 1
    assert len(response.data["rows"]) == response.data["summary"]["total"]


@pytest.mark.django_db
def test_another_workspaces_shipments_never_appear(workspace_owner, api_client):
    _workspace, user = workspace_owner
    other_user = get_user_model().objects.create_user(username="rival-clerk", password="x")
    rival = Workspace.objects.create(name="Rival Customs", created_by=other_user)
    make_shipment(rival, other_user, reference="SHP-2026-0730")

    response = api_client.get(reverse("shipment-queue"))

    assert response.data["rows"] == []


@pytest.mark.django_db
def test_the_queue_needs_a_session():
    response = APIClient().get(reverse("shipment-queue"))

    assert response.status_code in {401, 403}
