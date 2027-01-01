"""GET /api/queue/ — one row per unresolved exception, priced and ranked."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.accounts.models import ImporterClient, UserProfile, Workspace, WorkspaceMembership
from apps.documents.tests.support import build_bundle
from apps.landed_cost.models import LandedCostValuation
from apps.shipments.models import Shipment
from apps.shipments.services.exception_queue import QueueFilters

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


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def make_shipment(workspace, user, **overrides) -> Shipment:
    defaults = {
        "reference": "SHP-2026-0800",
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


def check(client, shipment) -> None:
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}), {}, format="json"
    )
    assert response.status_code == 201, response.data


def queue(client, **params):
    response = client.get(reverse("exception-queue"), params or None)
    assert response.status_code == 200, response.data
    return response.data


def keys(payload) -> list[str]:
    return [row["exception_key"] for row in payload["rows"]]


@pytest.mark.django_db
def test_a_conflict_is_one_row_with_the_contract_fields(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = make_shipment(workspace, user)
    build_bundle(shipment, {"export_declaration": {"quantity": "12"}})
    check(api_client, shipment)

    payload = queue(api_client)

    # The checker reports the odd document against each carrier it disagrees
    # with; quantity is carried by the invoice and the export declaration in
    # the ACD set, so one wrong value is one addressable finding.
    assert len(payload["rows"]) == 1, payload["rows"]
    assert {row["field_name"] for row in payload["rows"]} == {"quantity"}
    row = payload["rows"][0]
    assert row["exception_type"] == "discrepancy"
    assert row["shipment_ref"] == "SHP-2026-0800"
    assert row["importer"] == "Nairobi Retail Ltd"
    assert row["field_name"] == "quantity"
    assert sorted(row["documents"]) == ["commercial_invoice", "export_declaration"]
    assert row["detail"]
    assert row["blocked"] is True
    assert row["free_days_remaining"] == 4
    assert row["days_overdue"] == 0
    assert row["customer_tier"] is None
    assert row["money_at_risk"] is None
    # No valuation on file, so the duty exposure is unknown — never 0.00.
    assert row["money_at_risk_unpriced"] is True
    assert payload["summary"]["total"] == 1
    assert payload["summary"]["by_type"]["discrepancy"] == 1
    assert payload["summary"]["unpriced"] == 1
    assert payload["sort"] == "money_at_risk"
    assert payload["generated_at"]


@pytest.mark.django_db
def test_missing_paperwork_lists_one_row_per_document(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = make_shipment(workspace, user)
    build_bundle(shipment, {"freight_invoice": None, "export_declaration": None})
    check(api_client, shipment)

    payload = queue(api_client)

    missing = [row for row in payload["rows"] if row["exception_type"] == "missing_document"]
    assert {row["exception_key"] for row in missing} == {
        "missing_document:freight_invoice",
        "missing_document:export_declaration",
    }
    assert all(row["resolvable"] is False for row in missing)
    assert payload["summary"]["blocked"] == len(payload["rows"])


@pytest.mark.django_db
def test_an_unaudited_file_is_one_audit_pending_row(workspace_owner, api_client):
    workspace, user = workspace_owner
    make_shipment(workspace, user)

    payload = queue(api_client)

    assert keys(payload) == ["audit_pending"]
    assert payload["rows"][0]["detail"].startswith("No document audit has run")


@pytest.mark.django_db
def test_money_at_risk_multiplies_duty_by_conflicts_and_adds_demurrage(workspace_owner, api_client):
    workspace, user = workspace_owner
    # Two days past free time at 500/day, one conflict, a 100k KES valuation.
    shipment = make_shipment(
        workspace,
        user,
        ata_date=TODAY - timedelta(days=6),
        daily_demurrage_rate=Decimal("500.00"),
    )
    build_bundle(shipment, {"export_declaration": {"quantity": "12"}})
    LandedCostValuation.objects.create(
        shipment=shipment,
        workspace=workspace,
        currency="USD",
        totals={"kes": {"total": "100000.00"}, "total": "800.00"},
    )
    check(api_client, shipment)

    row = queue(api_client)["rows"][0]

    assert row["days_overdue"] == 2
    # 100,000 KES of duty x 1 unresolved finding + 2 days x 500.
    assert row["duty_at_risk"] == "100000.00"
    assert row["demurrage_at_risk"] == "1000.00"
    assert row["money_at_risk"] == "101000.00"
    assert row["money_at_risk_currency"] == "KES"
    assert row["money_at_risk_unpriced"] is False


@pytest.mark.django_db
def test_a_usd_valuation_without_fx_reports_parts_and_no_total(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = make_shipment(
        workspace, user, ata_date=TODAY - timedelta(days=5), daily_demurrage_rate=Decimal("200.00")
    )
    build_bundle(shipment, {"export_declaration": {"quantity": "12"}})
    LandedCostValuation.objects.create(
        shipment=shipment, workspace=workspace, currency="USD", totals={"total": "800.00"}
    )
    check(api_client, shipment)

    row = queue(api_client)["rows"][0]

    # 800 USD and 200 KES do not add up: both parts are reported, the total is not.
    assert row["duty_at_risk"] == "800.00"
    assert row["demurrage_at_risk"] == "200.00"
    assert row["money_at_risk"] is None
    assert row["money_at_risk_currency"] is None
    assert row["money_at_risk_unpriced"] is True


@pytest.mark.django_db
def test_resolved_conflicts_leave_the_queue(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = make_shipment(workspace, user)
    build_bundle(shipment, {"export_declaration": {"quantity": "12"}})
    check(api_client, shipment)
    open_keys = keys(queue(api_client))
    assert len(open_keys) == 1

    for key in open_keys:
        response = api_client.post(
            reverse(
                "shipment-discrepancy-resolve",
                kwargs={"shipment_id": shipment.pk, "finding_key": key},
            ),
            {"resolution_action": "accept_source_a", "reason": "Invoice is the source of truth"},
            format="json",
        )
        assert response.status_code == 201, response.data

    payload = queue(api_client)
    assert payload["rows"] == []
    assert payload["summary"]["total"] == 0


@pytest.mark.django_db
def test_sorting_by_free_days_and_customer_tier(workspace_owner, api_client):
    workspace, user = workspace_owner
    key_client = ImporterClient.objects.create(
        workspace=workspace, name="Key Importer", tier="A", created_by=user
    )
    late = make_shipment(
        workspace,
        user,
        reference="SHP-2026-0801",
        ata_date=TODAY - timedelta(days=6),
        importer_client=key_client,
        importer_name="Key Importer",
    )
    fresh = make_shipment(workspace, user, reference="SHP-2026-0802")
    for shipment in (late, fresh):
        build_bundle(shipment, {"export_declaration": {"quantity": "12"}})
        check(api_client, shipment)

    by_free_days = queue(api_client, sort="free_days")
    assert by_free_days["sort"] == "free_days"
    assert {row["shipment_ref"] for row in by_free_days["rows"][:1]} == {"SHP-2026-0801"}
    assert {row["shipment_ref"] for row in by_free_days["rows"][1:]} == {"SHP-2026-0802"}

    by_tier = queue(api_client, sort="customer_tier")
    assert [row["customer_tier"] for row in by_tier["rows"]] == ["A", None]


@pytest.mark.django_db
def test_filters_narrow_the_queue_and_echo_themselves(workspace_owner, api_client):
    workspace, user = workspace_owner
    tier_a = ImporterClient.objects.create(
        workspace=workspace, name="Tier A Ltd", tier="A", created_by=user
    )
    shipment = make_shipment(
        workspace,
        user,
        importer_client=tier_a,
        importer_name="Tier A Ltd",
        ata_date=TODAY - timedelta(days=6),
        daily_demurrage_rate=Decimal("500.00"),
    )
    build_bundle(shipment, {"export_declaration": {"quantity": "12"}})
    LandedCostValuation.objects.create(
        shipment=shipment,
        workspace=workspace,
        currency="USD",
        totals={"kes": {"total": "600000.00"}},
    )
    check(api_client, shipment)

    assert queue(api_client, customer_tier="A")["summary"]["total"] == 1
    assert queue(api_client)["summary"]["total"] == 1
    assert queue(api_client, customer_tier="B")["summary"]["total"] == 0
    # 600,000 KES x 1 finding + 2 days x 500 = 601,000.
    assert queue(api_client, min_money_at_risk="601000")["summary"]["total"] == 1
    assert queue(api_client, min_money_at_risk="601001")["summary"]["total"] == 0
    # Two days past free time: remaining is -2, so a ceiling of -3 excludes it
    # and every ceiling at or above -2 keeps it (overdue is the urgent case).
    assert queue(api_client, max_free_days=-3)["summary"]["total"] == 0
    assert queue(api_client, max_free_days=-2)["summary"]["total"] == 1
    assert queue(api_client, max_free_days=2)["summary"]["total"] == 1
    assert queue(api_client, blocked_only=True)["summary"]["total"] == 1

    echoed = queue(api_client, customer_tier="A", max_free_days=2, blocked_only=True)
    assert echoed["filters"] == {
        "min_money_at_risk": None,
        "max_free_days": 2,
        "blocked_only": True,
        "customer_tier": "A",
    }


@pytest.mark.django_db
def test_missing_paperwork_is_one_repair_row_not_a_conflict(workspace_owner, api_client):
    """A filed-but-absent document is paperwork, not a source to accept.

    The findings for an unfiled export declaration carry the values of the
    documents that did state the field. Read as conflicts they would offer an
    "accept" the resolution service has to refuse, and multiply the exposure by
    the number of fields the missing document would have carried.
    """
    workspace, user = workspace_owner
    shipment = make_shipment(workspace, user)
    build_bundle(shipment, {"export_declaration": None})
    check(api_client, shipment)

    payload = queue(api_client)
    rows = payload["rows"]
    assert payload["summary"]["by_type"]["discrepancy"] == 0
    assert {row["exception_type"] for row in rows} == {"missing_document"}
    assert all(row["recommended_action"] is None for row in rows)
    assert all(row["resolvable"] is False for row in rows)
    # One row per unfiled document, not one row per field it would have carried.
    keys = [row["exception_key"] for row in rows]
    assert keys == ["missing_document:export_declaration"]
    # No conflict, so nothing is multiplied into duty at risk.
    assert rows[0]["duty_at_risk"] is None


@pytest.mark.django_db
@pytest.mark.parametrize(
    "params",
    [
        {"sort": "reference"},
        {"min_money_at_risk": "-1"},
        {"min_money_at_risk": "lots"},
        {"max_free_days": "soon"},
        {"blocked_only": "maybe"},
        {"customer_tier": "Z"},
    ],
)
def test_bad_query_parameters_are_rejected(api_client, params):
    response = api_client.get(reverse("exception-queue"), params)
    assert response.status_code == 400, response.data


def test_queue_filters_parse_defaults():
    filters = QueueFilters.parse({})
    assert filters.min_money_at_risk is None
    assert filters.max_free_days is None
    assert filters.blocked_only is False
    assert filters.customer_tier == ""


def test_queue_filters_reject_a_negative_money_floor():
    with pytest.raises(ValidationError):
        QueueFilters.parse({"min_money_at_risk": "-0.01"})
