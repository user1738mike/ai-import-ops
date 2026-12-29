"""Export pack gates and the three gated downloads."""

import csv
import io
import json
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import ImporterClient
from apps.accounts.services import create_workspace_for_user
from apps.documents.tests.support import build_bundle
from apps.shipments.models import Shipment


@pytest.fixture
def broker(db):
    return get_user_model().objects.create_user(username="export-broker", password="x")


@pytest.fixture
def client_for(broker):
    client = APIClient()
    client.force_authenticate(user=broker)
    return client


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(user, reference="SHP-EXPORT-0001"):
    workspace = create_workspace_for_user(user, f"{reference} workspace")
    importer = ImporterClient.objects.create(
        workspace=workspace,
        name="Nairobi Retail Ltd",
        tax_id="P051234567X",
        created_by=user,
    )
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        importer_client=importer,
        workspace=workspace,
        transport_mode="sea",
        port_of_loading="CNSHA",
        port_of_discharge="KEMBA",
        bill_or_awb_number="MSKU9048211",
        created_by=user,
    )


def _check(client, shipment):
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data


def _valuation(client, shipment):
    response = client.post(
        reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk}),
        {
            "currency": "USD",
            "incoterm": "FOB",
            "freight": "5.00",
            "insurance": "1.00",
            "exchange_rate": "129.500000",
            "rate_source": "CBK",
            "rate_date": "2026-12-20",
            "lines": [
                {
                    "description": "Control panels",
                    "quantity": "10",
                    "unit": "pcs",
                    "unit_price": "2.50",
                    "hs_code": "8537100000",
                    "non_excisable": True,
                }
            ],
        },
        format="json",
    )
    assert response.status_code == 201, response.data


# A packet whose documents agree with each other and with the valuation the
# export tests save, so the export gates are about the gates rather than fixtures.
READY_OVERRIDES = {
    "commercial_invoice": {
        "hs_code": "8537100000",
        "product_name": "Control panels",
        "value": "25.00",
        "freight_amount": "5.00",
    },
    "packing_list": {"hs_code": "8537100000", "product_name": "Control panels"},
    "export_declaration": {
        "hs_code": "8537100000",
        "product_name": "Control panels",
        "value": "25.00",
    },
    "bill_of_lading": {
        "product_name": "Control panels",
        "container_number": "MSKU9048211",
    },
    "freight_invoice": {"freight_amount": "5.00"},
    "idf_permit": {
        "idf_number": "IDF-2026-000123",
        "importer_name": "Nairobi Retail Ltd",
        "hs_code": "8537100000",
    },
}


def _preflight(client, shipment):
    response = client.post(
        reverse("shipment-preflight", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response.data


def _ready_shipment(client, user, reference="SHP-EXPORT-READY"):
    shipment = _shipment(user, reference)
    build_bundle(shipment, overrides=READY_OVERRIDES)
    _check(client, shipment)
    _valuation(client, shipment)
    report = _preflight(client, shipment)
    assert report["blockers"] == [], report["blockers"]
    return shipment


@pytest.mark.django_db
def test_empty_packet_reports_every_gate_as_blocked(client_for, broker):
    shipment = _shipment(broker)

    response = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": shipment.pk}))

    assert response.status_code == 200
    body = response.data
    assert body["ready"] is False
    assert [gate["key"] for gate in body["gates"]] == [
        "discrepancies",
        "documents",
        "valuation",
        "preflight",
    ]
    assert all(gate["passed"] is False for gate in body["gates"])
    assert [download["enabled"] for download in body["downloads"]] == [False, False, False]
    codes = {blocker["code"] for blocker in body["blockers"]}
    assert {"no_check", "no_valuation", "preflight_not_run"} <= codes


@pytest.mark.django_db
def test_audited_packet_without_valuation_is_still_blocked(client_for, broker):
    shipment = _shipment(broker)
    build_bundle(shipment)
    _check(client_for, shipment)

    body = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": shipment.pk})).data

    assert body["ready"] is False
    gate = {gate["key"]: gate for gate in body["gates"]}
    assert gate["discrepancies"]["passed"] is True
    assert gate["documents"]["passed"] is True
    assert gate["valuation"]["passed"] is False


@pytest.mark.django_db
def test_ready_packet_enables_every_download(client_for, broker):
    shipment = _ready_shipment(client_for, broker)

    body = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": shipment.pk})).data

    assert body["ready"] is True
    assert body["blockers"] == []
    assert all(download["enabled"] for download in body["downloads"])
    assert body["check_rules_version"] == "acd_v1"


@pytest.mark.django_db
def test_blocked_downloads_return_conflict_with_the_blockers(client_for, broker):
    shipment = _shipment(broker)

    names = (
        "shipment-export-csv",
        "shipment-export-audit-report",
        "shipment-export-cost-summary",
    )
    for name in names:
        response = client_for.get(reverse(name, kwargs={"shipment_id": shipment.pk}))
        assert response.status_code == 409, name
        assert response.data["blockers"]


@pytest.mark.django_db
def test_customs_entry_csv_carries_the_declaration_data(client_for, broker):
    shipment = _ready_shipment(client_for, broker)

    response = client_for.get(reverse("shipment-export-csv", kwargs={"shipment_id": shipment.pk}))

    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/csv")
    assert shipment.reference in response["Content-Disposition"]
    rows = list(csv.reader(io.StringIO(response.content.decode())))
    flat = [";".join(row) for row in rows]
    assert any("853710" in line for line in flat)
    assert any("MSKU9048211" in line for line in flat)
    assert any("Rules version;acd_v1" in line for line in flat)
    assert any("Total" in line and "KES" in line for line in flat) or any(
        "KES Total" in line for line in flat
    )


@pytest.mark.django_db
def test_cost_summary_walks_the_statutory_chain(client_for, broker):
    shipment = _ready_shipment(client_for, broker)

    response = client_for.get(
        reverse("shipment-export-cost-summary", kwargs={"shipment_id": shipment.pk})
    )

    assert response.status_code == 200
    text = response.content.decode()
    for label in (
        "CIF customs value",
        "IDF (2.5% CIF, min KES 5,000)",
        "RDL (2.0% CIF)",
        "Import VAT (16%)",
        "Total landed cost",
    ):
        assert label in text
    rows = list(csv.reader(io.StringIO(text)))
    cif_row = next(row for row in rows if row and row[0] == "CIF customs value")
    assert Decimal(cif_row[1]) == Decimal("31.00")
    assert Decimal(cif_row[2]) == Decimal("4014.50")


@pytest.mark.django_db
def test_audit_report_is_json_with_rules_version_and_snippets(client_for, broker):
    shipment = _ready_shipment(client_for, broker)

    response = client_for.get(
        reverse("shipment-export-audit-report", kwargs={"shipment_id": shipment.pk})
    )

    assert response.status_code == 200
    report = json.loads(response.content.decode())
    assert report["check"]["rules_version"] == "acd_v1"
    assert report["shipment"]["reference"] == shipment.reference
    assert report["documents"]
    for document in report["documents"]:
        assert document["file_hash"]
        assert document["extraction_runs"]
    assert report["valuation"]["totals"]["cif"] == "31.00"
    assert report["milestones"]["current_stage"] == "packet_received"


@pytest.mark.django_db
def test_export_pack_is_tenant_scoped(client_for, broker):
    outsider = get_user_model().objects.create_user(username="export-outsider", password="x")
    other = _shipment(outsider, reference="SHP-EXPORT-FOREIGN")

    response = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": other.pk}))

    assert response.status_code == 404
