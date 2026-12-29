"""The eight KRA pre-flight checks, the three endpoints, and the export gate.

Each check has a known-good packet that clears it and a known-bad one that makes
it speak. The bad fixture is always a single deliberate defect in an otherwise
clean packet, so a failing assertion names the check that went wrong rather than
a pile of fixture noise.
"""

from __future__ import annotations

import json
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import ImporterClient, Workspace
from apps.accounts.services import create_workspace_for_user
from apps.documents.tests.support import build_bundle
from apps.landed_cost.models import LandedCostValuation, ValuationLine
from apps.shipments.models import PreflightRun, Shipment
from apps.shipments.services.preflight import (
    CHECK_SPECS,
    MIN_HISTORY_LINES,
    is_english,
    names_match,
)

CLEAN_DOCUMENTS: dict[str, dict[str, object]] = {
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

VALUATION_LINES = [
    {
        "description": "Control panels",
        "quantity": "10",
        "unit": "pcs",
        "unit_price": "2.50",
        "hs_code": "8537100000",
        "non_excisable": True,
    }
]


@pytest.fixture
def broker(db):
    return get_user_model().objects.create_user(username="preflight-broker", password="x")


@pytest.fixture
def client_for(broker):
    client = APIClient()
    client.force_authenticate(user=broker)
    return client


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _importer_for(user):
    """One workspace and one importer per user: a clerk has one agency here."""
    workspace = Workspace.objects.filter(memberships__user=user).order_by("pk").first()
    if workspace is None:
        workspace = create_workspace_for_user(user, f"{user.username} workspace")
    importer, _created = ImporterClient.objects.get_or_create(
        workspace=workspace,
        name="Nairobi Retail Ltd",
        defaults={"tax_id": "P051234567X", "created_by": user},
    )
    return workspace, importer


def _shipment(user, reference="SHP-PREFLIGHT-0001", **overrides):
    workspace, importer = _importer_for(user)
    values = {
        "reference": reference,
        "importer_name": "Nairobi Retail Ltd",
        "importer_client": importer,
        "workspace": workspace,
        "transport_mode": "sea",
        "port_of_loading": "CNSHA",
        "port_of_discharge": "KEMBA",
        "bill_or_awb_number": "MSKU9048211",
        "created_by": user,
    }
    values.update(overrides)
    return Shipment.objects.create(**values)


def _valuation(shipment, *, lines=None, freight="5.00", insurance="1.00", currency="USD"):
    """Persist a valuation the way the landed-cost endpoint would."""
    from apps.landed_cost.services.valuation import compute, save_shipment_valuation

    request, result = compute(
        {
            "currency": currency,
            "incoterm": "FOB",
            "freight": freight,
            "insurance": insurance,
            "exchange_rate": "129.500000",
            "rate_source": "CBK",
            "rate_date": "2026-12-20",
            "lines": lines if lines is not None else VALUATION_LINES,
        }
    )
    return save_shipment_valuation(shipment, request, result)


def _packet(user, *, documents=None, reference="SHP-PREFLIGHT-0001", **shipment_overrides):
    """A clean packet with one document's fields deliberately changed."""
    shipment = _shipment(user, reference, **shipment_overrides)
    overrides = {key: dict(values) for key, values in CLEAN_DOCUMENTS.items()}
    for document_type, values in (documents or {}).items():
        overrides[document_type] = {**overrides.get(document_type, {}), **values}
    build_bundle(shipment, overrides=overrides)
    return shipment


def _report(client, shipment):
    response = client.post(
        reverse("shipment-preflight", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response.data


def _check(report, key):
    """The findings of one check, blockers and warnings together."""
    return [
        item
        for item in report["blockers"] + report["warnings"] + report["info"]
        if item["check"] == key
    ]


def _blockers(report, key):
    return [item for item in report["blockers"] if item["check"] == key]


def _warnings(report, key):
    return [item for item in report["warnings"] if item["check"] == key]


@pytest.mark.django_db
def test_the_clean_packet_clears_every_check(client_for, broker):
    shipment = _packet(broker)
    _valuation(shipment)

    report = _report(client_for, shipment)

    assert report["overall_status"] == "clear"
    assert report["blockers"] == []
    assert report["warnings"] == []
    statuses = {check["key"]: check["status"] for check in report["checks"]}
    assert statuses == {key: "pass" for key, _label in CHECK_SPECS}
    # One info row per check: the report never passes anything silently.
    assert {item["check"] for item in report["info"]} == {key for key, _label in CHECK_SPECS}
    assert report["counts"]["blockers"] == 0
    assert report["rules_version"] == "kra_preflight_v1"


@pytest.mark.django_db
def test_every_finding_carries_its_document_field_and_page(client_for, broker):
    shipment = _packet(
        broker,
        documents={"commercial_invoice": {"hs_code": "8537100"}},
    )
    _valuation(shipment)

    report = _report(client_for, shipment)

    for item in report["blockers"] + report["warnings"] + report["info"]:
        assert set(item) >= {
            "check",
            "severity",
            "message",
            "document_type",
            "field_name",
            "page_number",
        }
        assert item["message"].strip()
        assert item["document_type"]
        assert item["field_name"]
    hs = _blockers(report, "hs_code_in_cet")[0]
    assert hs["document_type"] == "commercial_invoice"
    assert hs["field_name"] == "hs_code"
    assert hs["page_number"] == 1


@pytest.mark.django_db
def test_a_row_that_names_a_document_field_carries_its_page(client_for, broker):
    """The report is only jumpable if the citation and the page agree."""
    shipment = _packet(broker)
    _valuation(shipment)

    rows = {item["check"]: item for item in _report(client_for, shipment)["info"]}

    # A field the extractor cited on a page: the row carries that page.
    assert rows["hs_code_in_cet"]["page_number"] == 1
    assert rows["description_tariff_match"]["page_number"] == 1
    assert rows["container_iso6346"]["page_number"] == 1
    # A fact that lives on the record rather than on a PDF: named, never paged.
    assert rows["bl_number_format"]["document_type"] == "shipment"
    assert rows["bl_number_format"]["field_name"] == "bill_or_awb_number"
    assert rows["bl_number_format"]["page_number"] is None
    assert rows["importer_pin"]["document_type"] == "importer_client"
    assert rows["importer_pin"]["page_number"] is None
    # The band judges the invoice's unit price, so that is what it cites; the
    # page comes from that field when the extraction carries one.
    assert rows["declared_value_band"]["field_name"] == "unit_price"


# ------------------------------------------------------------------ one per check


@pytest.mark.django_db
def test_check_1_blocks_an_hs_code_that_is_not_ten_digits(client_for, broker):
    shipment = _packet(broker, documents={"commercial_invoice": {"hs_code": "8537100"}})
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "hs_code_in_cet")[0]
    assert "ten digits" in blocker["message"]
    assert report["overall_status"] == "blocked"


@pytest.mark.django_db
def test_check_1_blocks_an_hs_code_the_cet_does_not_carry(client_for, broker):
    shipment = _packet(broker, documents={"commercial_invoice": {"hs_code": "1234567890"}})
    _valuation(shipment)

    report = _report(client_for, shipment)

    assert "not in the EAC CET nomenclature" in _blockers(report, "hs_code_in_cet")[0]["message"]


@pytest.mark.django_db
def test_check_2_blocks_a_description_that_is_not_english(client_for, broker):
    shipment = _packet(
        broker,
        documents={
            "commercial_invoice": {"product_name": "控制面板"},
            "packing_list": {"product_name": "控制面板"},
            "export_declaration": {"product_name": "控制面板"},
            "bill_of_lading": {"product_name": "控制面板"},
        },
    )
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "description_tariff_match")[0]
    assert "not English" in blocker["message"]
    assert blocker["document_type"] == "commercial_invoice"


@pytest.mark.django_db
def test_check_2_warns_when_the_description_shares_no_tariff_word(client_for, broker):
    shipment = _packet(
        broker,
        documents={
            "commercial_invoice": {"product_name": "Assorted household sundries"},
            "packing_list": {"product_name": "Assorted household sundries"},
            "export_declaration": {"product_name": "Assorted household sundries"},
            "bill_of_lading": {"product_name": "Assorted household sundries"},
        },
    )
    _valuation(shipment)

    report = _report(client_for, shipment)

    warning = _warnings(report, "description_tariff_match")[0]
    assert "shares no word with its tariff line" in warning["message"]
    assert report["overall_status"] == "warned"


@pytest.mark.django_db
def test_check_3_blocks_an_idf_number_of_the_wrong_shape(client_for, broker):
    shipment = _packet(broker, documents={"idf_permit": {"idf_number": "INV-2026-0001"}})
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "idf_number_format")[0]
    assert "IDF prefix" in blocker["message"]
    assert blocker["page_number"] == 1


@pytest.mark.django_db
def test_check_3_blocks_when_the_idf_document_is_missing(client_for, broker):
    shipment = _shipment(broker)
    overrides = {key: value for key, value in CLEAN_DOCUMENTS.items() if key != "idf_permit"}
    build_bundle(shipment, overrides=overrides)
    _valuation(shipment)

    report = _report(client_for, shipment)

    assert "not in the packet" in _blockers(report, "idf_number_format")[0]["message"]


@pytest.mark.django_db
def test_check_4_blocks_a_container_number_with_a_bad_check_digit(client_for, broker):
    shipment = _packet(
        broker,
        documents={"bill_of_lading": {"container_number": "MSKU9048210"}},
    )
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "container_iso6346")[0]
    assert "checksum mismatch" in blocker["message"]
    assert blocker["field_name"] == "container_number"


@pytest.mark.django_db
def test_check_4_validates_every_container_on_the_bill(client_for, broker):
    shipment = _packet(
        broker,
        documents={"bill_of_lading": {"container_number": "MSKU9048211, TGHU1234563"}},
    )
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "container_iso6346")[0]
    assert "TGHU1234563" in blocker["message"]
    assert blocker["value"] == "TGHU1234563"


@pytest.mark.django_db
def test_check_5_blocks_a_bill_number_that_is_not_a_bill_number(client_for, broker):
    shipment = _packet(broker, bill_or_awb_number="????")
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "bl_number_format")[0]
    assert "5 to 30 characters" in blocker["message"]
    assert blocker["field_name"] == "bill_or_awb_number"


@pytest.mark.django_db
def test_check_5_names_a_carrier_from_the_scac_table(client_for, broker):
    shipment = _packet(broker, bill_or_awb_number="MAEU7654320")
    _valuation(shipment)

    report = _report(client_for, shipment)

    info = _check(report, "bl_number_format")[0]
    assert "Maersk" in info["message"]


@pytest.mark.django_db
def test_check_6_blocks_a_customs_value_the_parts_do_not_add_up_to(client_for, broker):
    shipment = _packet(broker, documents={"commercial_invoice": {"value": "40.00"}})
    _valuation(shipment)

    report = _report(client_for, shipment)

    blocker = _blockers(report, "customs_value_reconciliation")[0]
    assert "does not match the FOB" in blocker["message"]
    assert blocker["document_type"] == "commercial_invoice"
    assert blocker["field_name"] == "value"


@pytest.mark.django_db
def test_check_6_blocks_a_declared_value_the_freight_does_not_explain(client_for, broker):
    shipment = _packet(broker)
    valuation = _valuation(shipment)
    # The valuation's own arithmetic is consistent; the declaration saved a CIF
    # that its parts cannot produce. Written directly, because no endpoint can.
    totals = dict(valuation.totals)
    totals["cif"] = "31.00"
    valuation.totals = {**totals, "freight": "9.00"}
    valuation.save(update_fields=["totals"])

    report = _report(client_for, shipment)

    blocker = _blockers(report, "customs_value_reconciliation")[0]
    assert "freight 9.00" in blocker["message"]


@pytest.mark.django_db
def test_check_7_warns_when_a_unit_value_leaves_its_band(client_for, broker):
    # Three comparable lines from the same origin, same HS code, same currency.
    for index in range(MIN_HISTORY_LINES):
        past = _packet(broker, reference=f"SHP-PREFLIGHT-PAST-{index}")
        _valuation(past, lines=[{**VALUATION_LINES[0], "unit_price": "10.00"}])
    shipment = _packet(broker, reference="SHP-PREFLIGHT-TODAY")
    _valuation(shipment)  # 2.50 per unit against a 10.00 history

    report = _report(client_for, shipment)

    warning = _warnings(report, "declared_value_band")[0]
    assert "outside the band" in warning["message"]
    assert report["overall_status"] == "warned"


@pytest.mark.django_db
def test_check_7_reports_history_instead_of_a_verdict_below_the_gate(client_for, broker):
    past = _packet(broker, reference="SHP-PREFLIGHT-ONE-PAST")
    _valuation(past, lines=[{**VALUATION_LINES[0], "unit_price": "10.00"}])
    shipment = _packet(broker, reference="SHP-PREFLIGHT-TODAY")
    _valuation(shipment)

    report = _report(client_for, shipment)

    info = _check(report, "declared_value_band")[0]
    assert info["severity"] == "info"
    assert "a band needs 3" in info["message"]


@pytest.mark.django_db
def test_check_8_blocks_an_importer_pin_that_is_not_a_pin(client_for, broker):
    shipment = _packet(broker)
    ImporterClient.objects.filter(pk=shipment.importer_client_id).update(tax_id="12345")
    _valuation(shipment)

    report = _report(client_for, shipment)

    assert "not the KRA shape" in _blockers(report, "importer_pin")[0]["message"]


@pytest.mark.django_db
def test_check_8_blocks_an_inactive_importer(client_for, broker):
    shipment = _packet(broker)
    ImporterClient.objects.filter(pk=shipment.importer_client_id).update(is_active=False)
    _valuation(shipment)

    report = _report(client_for, shipment)

    assert "is inactive" in _blockers(report, "importer_pin")[0]["message"]


@pytest.mark.django_db
def test_check_8_blocks_a_consignee_the_importer_does_not_name(client_for, broker):
    shipment = _packet(broker, importer_name="Mombasa Traders Ltd")
    _valuation(shipment)

    report = _report(client_for, shipment)

    assert "does not match the consignee" in _blockers(report, "importer_pin")[0]["message"]


# ------------------------------------------------------------------- the endpoints


@pytest.mark.django_db
def test_latest_is_404_before_the_first_run_and_returns_the_newest_after(client_for, broker):
    shipment = _packet(broker)
    _valuation(shipment)

    missing = client_for.get(
        reverse("shipment-preflight-latest", kwargs={"shipment_id": shipment.pk})
    )
    assert missing.status_code == 404
    assert "No KRA pre-flight" in missing.data["detail"]

    first = _report(client_for, shipment)
    second = _report(client_for, shipment)

    latest = client_for.get(
        reverse("shipment-preflight-latest", kwargs={"shipment_id": shipment.pk})
    )
    assert latest.status_code == 200
    assert latest.data["id"] == second["id"]
    assert latest.data["id"] != first["id"]
    assert latest.data["overall_status"] == "clear"


@pytest.mark.django_db
def test_a_run_is_persisted_with_its_actor_and_report(client_for, broker):
    shipment = _packet(broker)
    _valuation(shipment)

    report = _report(client_for, shipment)

    run = PreflightRun.objects.get(pk=report["id"])
    assert run.shipment_id == shipment.pk
    assert run.created_by == broker
    assert run.overall_status == "clear"
    assert run.result["checks"]
    assert report["created_by"] == "preflight-broker"


@pytest.mark.django_db
def test_the_report_exports_as_a_file_of_the_latest_run(client_for, broker):
    shipment = _packet(broker)
    _valuation(shipment)
    report = _report(client_for, shipment)

    response = client_for.get(
        reverse("shipment-export-preflight-report", kwargs={"shipment_id": shipment.pk})
    )

    assert response.status_code == 200
    assert response["Content-Type"].startswith("application/json")
    assert shipment.reference in response["Content-Disposition"]
    body = json.loads(response.content.decode())
    assert body["id"] == report["id"]
    assert body["checks"] == report["checks"]


@pytest.mark.django_db
def test_the_report_export_is_404_before_any_run(client_for, broker):
    shipment = _packet(broker)
    _valuation(shipment)

    response = client_for.get(
        reverse("shipment-export-preflight-report", kwargs={"shipment_id": shipment.pk})
    )

    assert response.status_code == 404


@pytest.mark.django_db
def test_preflight_is_tenant_scoped(client_for, broker):
    outsider = get_user_model().objects.create_user(username="preflight-outsider", password="x")
    other = _packet(outsider, reference="SHP-PREFLIGHT-FOREIGN")

    response = client_for.post(
        reverse("shipment-preflight", kwargs={"shipment_id": other.pk}), {}, format="json"
    )

    assert response.status_code == 404
    assert not PreflightRun.objects.filter(shipment=other).exists()


# ------------------------------------------------------------------- export gate


@pytest.mark.django_db
def test_a_preflight_blocker_closes_the_export_gate(client_for, broker):
    shipment = _packet(broker, documents={"idf_permit": {"idf_number": "NOPE"}})
    _valuation(shipment)
    report = _report(client_for, shipment)

    pack = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": shipment.pk})).data

    assert report["overall_status"] == "blocked"
    assert pack["ready"] is False
    assert pack["preflight_status"] == "blocked"
    gate = {item["key"]: item for item in pack["gates"]}["preflight"]
    assert gate["passed"] is False
    codes = {blocker["code"] for blocker in pack["blockers"]}
    assert "preflight:idf_number_format" in codes
    assert [download["enabled"] for download in pack["downloads"]] == [False, False, False]


@pytest.mark.django_db
def test_a_preflight_warning_keeps_the_export_gate_open(client_for, broker):
    shipment = _packet(
        broker,
        documents={
            "commercial_invoice": {"product_name": "Assorted household sundries"},
            "packing_list": {"product_name": "Assorted household sundries"},
            "export_declaration": {"product_name": "Assorted household sundries"},
            "bill_of_lading": {"product_name": "Assorted household sundries"},
        },
    )
    _valuation(shipment)
    report = _report(client_for, shipment)

    pack = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": shipment.pk})).data

    assert report["overall_status"] == "warned"
    gate = {item["key"]: item for item in pack["gates"]}["preflight"]
    assert gate["passed"] is True
    assert "warning" in gate["detail"]


@pytest.mark.django_db
def test_an_unrun_preflight_blocks_the_export(client_for, broker):
    shipment = _packet(broker)
    _valuation(shipment)

    pack = client_for.get(reverse("shipment-export-pack", kwargs={"shipment_id": shipment.pk})).data

    assert pack["ready"] is False
    assert pack["preflight_status"] is None
    assert "preflight_not_run" in {blocker["code"] for blocker in pack["blockers"]}


# ----------------------------------------------------------------- unit-level facts


def test_the_cet_lookup_and_tariff_context_agree():
    from apps.landed_cost.calculators.hs_lookup import lookup_hs6, tariff_context

    entry = lookup_hs6("8537100000")
    assert entry.code == "853710"
    context = tariff_context("8537100000")
    # Subheading, heading and chapter, broadest last.
    assert len(context) >= 2
    assert context[0] == entry.description


def test_english_means_latin_script_words():
    assert is_english("Control panels")
    assert is_english("Café equipment")
    assert not is_english("控制面板")
    assert not is_english("")
    assert not is_english("1234 - 5678")


def test_names_match_ignores_punctuation_and_a_legal_suffix():
    assert names_match("Nairobi Retail Ltd", "NAIROBI RETAIL LIMITED")
    assert names_match("Nairobi Retail Ltd", "Nairobi Retail")
    assert not names_match("Nairobi Retail Ltd", "Mombasa Traders Ltd")


@pytest.mark.django_db
def test_a_valuation_with_no_lines_blocks_rather_than_clears(client_for, broker):
    shipment = _packet(broker)
    valuation = LandedCostValuation.objects.create(
        shipment=shipment,
        currency="USD",
        incoterm="FOB",
        totals={"fob": "0.00", "freight": "0.00", "insurance": "0.00", "cif": "0.00"},
    )

    report = _report(client_for, shipment)

    # The declared HS codes are checkable without the valuation; the customs
    # value is not, so that check blocks while the HS check still reports.
    assert _blockers(report, "customs_value_reconciliation")
    assert _check(report, "hs_code_in_cet")[0]["severity"] == "info"
    assert valuation.lines.count() == 0
    assert report["overall_status"] == "blocked"


@pytest.mark.django_db
def test_a_reviewers_correction_is_what_the_next_preflight_reads(client_for, broker):
    """A confirmed container number must clear the check it failed before."""
    shipment = _packet(
        broker,
        documents={"bill_of_lading": {"container_number": "MSKU9048210"}},
    )
    _valuation(shipment)
    assert _blockers(_report(client_for, shipment), "container_iso6346")

    document = shipment.documents.get(document_type="bill_of_lading")
    from apps.documents.models import DocumentFieldVerification

    DocumentFieldVerification.objects.create(
        document=document,
        field_name="container_number",
        status="corrected",
        verified_value="MSKU9048211",
        source_page_number=1,
        source_snippet="Container No: MSKU9048211",
        confidence_score=Decimal("1.00000"),
        actor=broker,
        reason="Retyped from the scan.",
    )

    assert _blockers(_report(client_for, shipment), "container_iso6346") == []


@pytest.mark.django_db
def test_the_band_ignores_history_in_another_currency(client_for, broker):
    for index in range(MIN_HISTORY_LINES):
        past = _packet(broker, reference=f"SHP-PREFLIGHT-EUR-{index}")
        _valuation(
            past,
            currency="EUR",
            lines=[{**VALUATION_LINES[0], "unit_price": "10.00"}],
        )
    shipment = _packet(broker, reference="SHP-PREFLIGHT-USD-TODAY")
    _valuation(shipment)

    report = _report(client_for, shipment)

    # USD has no history: the EUR lines are not a band, they are a different
    # currency that nobody converted.
    info = _check(report, "declared_value_band")[0]
    assert info["severity"] == "info"
    assert "0 comparable line(s)" in info["message"]


@pytest.mark.django_db
def test_the_band_ignores_history_from_another_origin(client_for, broker):
    for index in range(MIN_HISTORY_LINES):
        past = _packet(
            broker,
            reference=f"SHP-PREFLIGHT-ORIGIN-{index}",
            port_of_loading="SGSIN",
        )
        _valuation(past, lines=[{**VALUATION_LINES[0], "unit_price": "10.00"}])
    shipment = _packet(broker, reference="SHP-PREFLIGHT-TODAY")
    _valuation(shipment)

    report = _report(client_for, shipment)

    info = _check(report, "declared_value_band")[0]
    assert info["severity"] == "info"


@pytest.mark.django_db
def test_an_air_shipment_skips_the_ocean_checks(client_for, broker):
    shipment = _packet(
        broker,
        reference="SHP-PREFLIGHT-AIR",
        transport_mode="air",
        bill_or_awb_number="17681234567",
        documents={
            "airway_bill": {
                "document_number": "17681234567",
                "product_name": "Control panels",
                "weight": "100",
                "weight_unit": "KG",
                "shipper_name": "Shenzhen Exports Ltd",
                "consignee_name": "Nairobi Retail Ltd",
            }
        },
    )
    _valuation(shipment)

    report = _report(client_for, shipment)

    statuses = {check["key"]: check["status"] for check in report["checks"]}
    assert statuses["container_iso6346"] == "skipped"
    assert statuses["bl_number_format"] == "skipped"


@pytest.mark.django_db
def test_a_line_valued_without_a_declared_ten_digit_code_blocks(client_for, broker):
    shipment = _packet(broker)
    _valuation(
        shipment,
        lines=[
            *VALUATION_LINES,
            {
                "description": "Control panels",
                "quantity": "1",
                "unit": "pcs",
                "unit_price": "1.00",
                "hs_code": "8507600000",
                "non_excisable": True,
            },
        ],
    )

    report = _report(client_for, shipment)

    blocker = _blockers(report, "hs_code_in_cet")[0]
    assert "no ten-digit HS code" in blocker["message"]
    assert ValuationLine.objects.filter(valuation__shipment=shipment, hs_code="850760").exists()
