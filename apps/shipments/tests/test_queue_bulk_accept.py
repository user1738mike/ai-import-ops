"""POST /api/queue/bulk-accept/ — the machine closes only what it can defend."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import UserProfile, Workspace, WorkspaceMembership
from apps.compliance.models import DiscrepancyResolution
from apps.documents.tests.support import build_bundle
from apps.shipments.models import Shipment
from apps.shipments.services.queue_actions import bulk_accept

TODAY = date.today()


@pytest.fixture
def workspace_owner(db):
    user = get_user_model().objects.create_user(username="bulk-clerk", password="x")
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


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def make_shipment(workspace, user, reference="SHP-2026-0900") -> Shipment:
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=TODAY,
        free_days_allowed=4,
    )


def checked(client, shipment) -> None:
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}), {}, format="json"
    )
    assert response.status_code == 201, response.data


def queue(client):
    response = client.get(reverse("exception-queue"))
    assert response.status_code == 200, response.data
    return response.data


def bulk(client, keys):
    return client.post(
        reverse("exception-queue-bulk-accept"), {"exception_keys": keys}, format="json"
    )


def conflicting_hs_code(workspace, user, client):
    """One valid ten-digit code against two eight-digit ones: a 0.95 call."""
    shipment = make_shipment(workspace, user)
    build_bundle(
        shipment,
        {"packing_list": {"hs_code": "84715000"}, "export_declaration": {"hs_code": "84715000"}},
    )
    checked(client, shipment)
    return shipment


@pytest.mark.django_db
def test_bulk_accept_applies_what_it_can_and_skips_the_rest(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = conflicting_hs_code(workspace, user, api_client)

    rows = queue(api_client)["rows"]
    strong = [row for row in rows if row["recommendation_confidence"] == "0.9500"]
    weak = [row for row in rows if row["recommendation_confidence"] == "0.7500"]
    assert len(strong) == 2, rows
    assert len(weak) == 1, rows

    response = bulk(api_client, [row["exception_key"] for row in rows])

    assert response.status_code == 200, response.data
    payload = response.data
    assert payload["accepted"] == 2
    assert payload["skipped"] == 1
    assert payload["failed"] == 0
    assert payload["threshold"] == "0.80"
    statuses = {result["exception_key"]: result["status"] for result in payload["results"]}
    assert all(statuses[row["exception_key"]] == "accepted" for row in strong)
    assert statuses[weak[0]["exception_key"]] == "skipped"
    assert DiscrepancyResolution.objects.filter(shipment=shipment).count() == 2

    # What was accepted has left the queue; what was skipped is still open.
    remaining = queue(api_client)["rows"]
    assert [row["exception_key"] for row in remaining] == [weak[0]["exception_key"]]


@pytest.mark.django_db
def test_the_threshold_is_a_real_comparison(workspace_owner, api_client):
    """A 0.95 recommendation is refused when the bar is raised above it."""
    workspace, user = workspace_owner
    shipment = conflicting_hs_code(workspace, user, api_client)
    rows = queue(api_client)["rows"]
    strong = [row for row in rows if row["recommendation_confidence"] == "0.9500"]
    assert strong

    payload = bulk_accept(
        Shipment.objects.filter(pk=shipment.pk),
        [row["exception_key"] for row in strong],
        threshold=Decimal("0.99"),
    )

    assert payload["accepted"] == 0
    assert payload["skipped"] == len(strong)
    assert payload["threshold"] == "0.99"
    assert "below the 0.99 bulk threshold" in payload["results"][0]["message"]
    assert DiscrepancyResolution.objects.filter(shipment=shipment).count() == 0


@pytest.mark.django_db
def test_rows_without_a_recommendation_and_unknown_keys_are_reported_per_item(
    workspace_owner, api_client
):
    workspace, user = workspace_owner
    shipment = make_shipment(workspace, user)
    # Both codes are well formed, so no side can be recommended.
    build_bundle(shipment, {"packing_list": {"hs_code": "8471300000"}})
    checked(api_client, shipment)

    undecidable = [row for row in queue(api_client)["rows"] if row["recommended_action"] is None]
    assert undecidable

    key = undecidable[0]["exception_key"]
    response = bulk(api_client, [key, "not-a-real-key", key])

    assert response.status_code == 200, response.data
    payload = response.data
    assert [result["status"] for result in payload["results"]] == ["skipped", "failed", "skipped"]
    assert "No recommendation" in payload["results"][0]["message"]
    assert "no longer open" in payload["results"][1]["message"]
    assert "Already handled" in payload["results"][2]["message"]
    assert payload["accepted"] == 0
    assert payload["failed"] == 1


@pytest.mark.django_db
def test_missing_paperwork_is_skipped_with_the_reason(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = make_shipment(workspace, user)
    build_bundle(shipment, {"packing_list": None})
    checked(api_client, shipment)

    rows = queue(api_client)["rows"]
    missing = [row for row in rows if row["exception_type"] == "missing_document"]
    assert missing

    response = bulk(api_client, [row["exception_key"] for row in missing])

    assert response.status_code == 200, response.data
    assert response.data["skipped"] == len(missing)
    assert "uploading or entering data" in response.data["results"][0]["message"]


@pytest.mark.django_db
def test_bulk_accept_validates_its_payload(api_client):
    assert bulk(api_client, []).status_code == 400
    assert (
        api_client.post(
            reverse("exception-queue-bulk-accept"),
            {"exception_keys": [f"key-{index}" for index in range(201)]},
            format="json",
        ).status_code
        == 400
    )
    assert (
        api_client.post(
            reverse("exception-queue-bulk-accept"), {"exception_keys": "nope"}, format="json"
        ).status_code
        == 400
    )


@pytest.mark.django_db
def test_the_queue_and_bulk_accept_require_authentication():
    anonymous = APIClient()
    assert anonymous.get(reverse("exception-queue")).status_code in {401, 403}
    assert anonymous.post(
        reverse("exception-queue-bulk-accept"), {"exception_keys": ["x"]}, format="json"
    ).status_code in {401, 403}
