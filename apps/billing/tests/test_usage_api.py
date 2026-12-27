"""Billing usage: plan configuration, cycle window, and the per-shipment register."""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Workspace
from apps.accounts.services import create_workspace_for_user
from apps.documents.tests.support import build_bundle
from apps.shipments.models import Shipment


@pytest.fixture
def broker(db):
    return get_user_model().objects.create_user(username="billing-broker", password="x")


@pytest.fixture
def client_for(broker):
    # A real session, so the active workspace resolves the way it does in the app.
    client = APIClient()
    client.force_login(broker)
    return client


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _workspace(user, *, plan_config=None, name="Nairobi Brokerage"):
    workspace = create_workspace_for_user(user, name)
    workspace.plan_config = plan_config
    workspace.save(update_fields=["plan_config"])
    return workspace


def _shipment(user, reference, workspace=None, **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        created_by=user,
        workspace=workspace,
        **kwargs,
    )


@pytest.mark.django_db
def test_unconfigured_plan_reports_no_pricing(client_for, broker):
    _workspace(broker)
    _shipment(broker, "SHP-BILL-0001")

    response = client_for.get(reverse("billing-usage"))

    assert response.status_code == 200, response.data
    body = response.data
    assert body["plan"]["configured"] is False
    assert body["plan"]["label"] == "Plan pricing not configured"
    assert body["fee"]["configured"] is False
    assert body["fee"]["total"] is None
    assert body["fee"]["message"] == "Pricing not configured in workspace settings."
    assert body["cycle"]["processed_shipments"] == 1
    assert body["shipments"][0]["billing_status"] == "unconfigured"


@pytest.mark.django_db
def test_configured_plan_prices_the_cycle(client_for, broker):
    _workspace(
        broker,
        plan_config={
            "tier": "Agency",
            "subscription_amount": "15000.00",
            "per_shipment_amount": "750.00",
            "currency": "KES",
        },
    )
    _shipment(broker, "SHP-BILL-0002")
    _shipment(broker, "SHP-BILL-0003")

    body = client_for.get(reverse("billing-usage")).data

    assert body["plan"]["configured"] is True
    assert body["plan"]["tier"] == "Agency"
    assert body["plan"]["label"] == "Agency"
    assert body["plan"]["subscription_amount"] == "15000.00"
    assert body["fee"]["configured"] is True
    assert Decimal(body["fee"]["total"]) == Decimal("16500.00")
    assert body["fee"]["currency"] == "KES"
    assert {row["billing_status"] for row in body["shipments"]} == {"per_shipment"}


@pytest.mark.django_db
def test_subscription_only_plan_marks_shipments_included(client_for, broker):
    _workspace(broker, plan_config={"subscription_amount": "9000.00", "currency": "KES"})
    _shipment(broker, "SHP-BILL-0004")

    body = client_for.get(reverse("billing-usage")).data

    assert body["fee"]["total"] == "9000.00"
    assert body["shipments"][0]["billing_status"] == "included"


@pytest.mark.django_db
def test_cycle_only_counts_shipments_created_this_month(client_for, broker):
    _workspace(broker)
    current = _shipment(broker, "SHP-BILL-THIS-MONTH")
    stale = _shipment(broker, "SHP-BILL-LAST-MONTH")
    stale.created_at = timezone.now() - timedelta(days=45)
    stale.save(update_fields=["created_at"])

    body = client_for.get(reverse("billing-usage")).data

    references = [row["reference"] for row in body["shipments"]]
    assert references == [current.reference]
    assert body["cycle"]["start"] in {
        date.today().replace(day=1).isoformat(),
        date.today().replace(day=1),
    }


@pytest.mark.django_db
def test_rows_report_documents_and_compliance_status(client_for, broker):
    _workspace(broker)
    clean = _shipment(broker, "SHP-BILL-CLEAN")
    build_bundle(clean)
    client_for.post(reverse("shipment-check", kwargs={"shipment_id": clean.pk}), {}, format="json")
    _shipment(broker, "SHP-BILL-UNAUDITED")

    body = client_for.get(reverse("billing-usage")).data
    rows = {row["reference"]: row for row in body["shipments"]}

    assert rows["SHP-BILL-CLEAN"]["compliance_status"] == "ready"
    # build_bundle files three documents; the count is what the register shows.
    assert rows["SHP-BILL-CLEAN"]["documents_audited"] >= 3
    assert rows["SHP-BILL-UNAUDITED"]["compliance_status"] == "not_audited"


@pytest.mark.django_db
def test_usage_is_tenant_scoped_to_the_active_workspace(client_for, broker):
    workspace = _workspace(broker)
    outsider = get_user_model().objects.create_user(username="billing-outsider", password="x")
    _shipment(broker, "SHP-BILL-MINE", workspace=workspace)
    _shipment(outsider, "SHP-BILL-FOREIGN")

    body = client_for.get(reverse("billing-usage")).data

    references = [row["reference"] for row in body["shipments"]]
    assert "SHP-BILL-FOREIGN" not in references
    assert Workspace.objects.filter(pk=workspace.pk).exists()


@pytest.mark.django_db
def test_billing_usage_requires_authentication(db):
    assert APIClient().get(reverse("billing-usage")).status_code in {401, 403}


@pytest.mark.django_db
def test_comparison_counts_the_previous_cycle(client_for, broker):
    workspace = _workspace(broker)
    _shipment(broker, "SHP-BILL-THIS", workspace=workspace)
    previous = timezone.localdate().replace(day=1) - timedelta(days=1)
    older = _shipment(broker, "SHP-BILL-LAST", workspace=workspace)
    Shipment.objects.filter(pk=older.pk).update(
        created_at=timezone.make_aware(
            timezone.datetime.combine(previous, timezone.datetime.min.time())
        )
    )

    body = client_for.get(reverse("billing-usage")).data

    assert body["cycle"]["processed_shipments"] == 1
    assert body["comparison"]["previous_cycle"]["processed_shipments"] == 1
    assert body["comparison"]["previous_cycle"]["end"] == previous
    assert body["comparison"]["delta"] == 0
