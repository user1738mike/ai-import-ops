"""Control-tower list, summary, export, and ingest endpoints."""

import csv
import io
from datetime import date, timedelta
from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.documents.tests.support import build_bundle, create_document
from apps.shipments.models import Shipment
from apps.shipments.services.triage import free_days_state, triage_shipment

FIXTURE_DIR = Path(__file__).parent.parent.parent / "documents" / "tests" / "fixtures"


@pytest.fixture
def broker(db):
    return get_user_model().objects.create_user(username="tower-broker", password="x")


@pytest.fixture
def client_for(broker):
    client = APIClient()
    client.force_authenticate(user=broker)
    return client


@pytest.fixture(autouse=True)
def disable_llm_by_default(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(user, reference, **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name=kwargs.pop("importer_name", "Nairobi Retail Ltd"),
        created_by=user,
        **kwargs,
    )


def _checked(client, shipment):
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response


def _list(client, **params):
    response = client.get(reverse("shipment-list"), params or None)
    assert response.status_code == 200, response.data
    return response.data


def _summary(client, **params):
    response = client.get(reverse("shipment-summary"), params or None)
    assert response.status_code == 200, response.data
    return response.data["counts"]


@pytest.mark.django_db
def test_list_returns_summary_rows_and_pagination(client_for, broker):
    clean = _shipment(broker, "SHP-TOWER-CLEAN")
    build_bundle(clean)
    _checked(client_for, clean)
    _shipment(broker, "SHP-TOWER-BARE")

    body = _list(client_for)

    assert body["summary"] == {
        "all_active": 2,
        "missing_paperwork": 1,
        "data_mismatches": 0,
        "demurrage_risk": 0,
        "ready_to_lodge": 1,
    }
    assert body["pagination"] == {
        "count": 2,
        "page": 1,
        "page_size": 25,
        "total_pages": 1,
        "showing_from": 1,
        "showing_to": 2,
    }
    references = {row["reference"] for row in body["results"]}
    assert references == {"SHP-TOWER-CLEAN", "SHP-TOWER-BARE"}
    clean_row = next(row for row in body["results"] if row["reference"] == "SHP-TOWER-CLEAN")
    bare_row = next(row for row in body["results"] if row["reference"] == "SHP-TOWER-BARE")
    assert clean_row["audit_status"]["ready_to_lodge"] is True
    assert clean_row["audit_status"]["unresolved_count"] == 0
    assert bare_row["audit_status"]["missing_document_types"] == [
        "commercial_invoice",
        "packing_list",
        "bill_of_lading",
    ]
    assert clean_row["audit_status"]["missing_document_types"] == []
    assert bare_row["audit_status"]["ready_to_lodge"] is False
    assert bare_row["free_days"]["status"] == "awaiting_ata"


@pytest.mark.django_db
def test_triage_buckets_filter_the_list(client_for, broker):
    mismatched = _shipment(broker, "SHP-TOWER-MISMATCH")
    build_bundle(mismatched, {"export_declaration": {"value": "101.00"}})
    _checked(client_for, mismatched)
    # No packet uploaded and never audited: the paperwork bucket.
    _shipment(broker, "SHP-TOWER-NODOCS")

    mismatches = _list(client_for, status="data_mismatches")
    assert [row["reference"] for row in mismatches["results"]] == ["SHP-TOWER-MISMATCH"]
    assert mismatches["pagination"]["count"] == 1
    # The summary counts stay global: the bucket only filters rows.
    assert mismatches["summary"]["all_active"] == 2

    paperwork = _list(client_for, status="missing_paperwork")
    assert [row["reference"] for row in paperwork["results"]] == ["SHP-TOWER-NODOCS"]

    ready = _list(client_for, status="ready_to_lodge")
    assert ready["results"] == []
    assert ready["summary"]["ready_to_lodge"] == 0

    assert _list(client_for, status="demurrage_risk")["results"] == []


@pytest.mark.django_db
def test_resolved_discrepancy_leaves_the_mismatch_bucket(client_for, broker):
    shipment = _shipment(broker, "SHP-TOWER-RESOLVED")
    build_bundle(shipment, {"export_declaration": {"value": "101.00"}})
    _checked(client_for, shipment)

    findings = client_for.get(
        reverse("shipment-discrepancies", kwargs={"shipment_id": shipment.pk})
    ).data["discrepancies"]
    key = next(item["finding_key"] for item in findings if item["code"] == "mismatch")
    resolved = client_for.post(
        reverse(
            "shipment-discrepancy-resolve",
            kwargs={"shipment_id": shipment.pk, "finding_key": key},
        ),
        {"resolution_action": "accept_source_a"},
        format="json",
    )
    assert resolved.status_code == 201, resolved.data

    body = _list(client_for, status="data_mismatches")
    assert body["results"] == []
    assert body["summary"]["data_mismatches"] == 0
    ready = _list(client_for, status="ready_to_lodge")
    assert [row["reference"] for row in ready["results"]] == ["SHP-TOWER-RESOLVED"]


@pytest.mark.django_db
def test_free_days_drive_the_demurrage_bucket(client_for, broker):
    today = date.today()
    overdue = _shipment(
        broker,
        "SHP-TOWER-OVERDUE",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=today - timedelta(days=8),
    )
    safe = _shipment(
        broker,
        "SHP-TOWER-SAFE",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        ata_date=today,
    )

    body = _list(client_for, status="demurrage_risk")
    assert [row["reference"] for row in body["results"]] == ["SHP-TOWER-OVERDUE"]
    assert body["summary"]["demurrage_risk"] == 1

    state = free_days_state(overdue)
    assert state.free_days_allowed == 4
    assert state.free_days_remaining == -4
    assert state.days_overdue == 4
    assert state.status == "overdue"
    assert free_days_state(safe).status == "healthy"
    assert triage_shipment(safe).demurrage_risk is False


@pytest.mark.django_db
def test_secondary_filters_and_search(client_for, broker):
    sea = _shipment(
        broker,
        "SHP-TOWER-SEA",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        bill_or_awb_number="MSKU9048210",
    )
    air = _shipment(
        broker,
        "SHP-TOWER-AIR",
        transport_mode="air",
        port_of_discharge="KENBO",
        importer_name="Mombasa Traders Ltd",
    )

    assert [row["reference"] for row in _list(client_for, transport_mode="air")["results"]] == [
        "SHP-TOWER-AIR"
    ]
    assert [
        row["reference"] for row in _list(client_for, port_of_discharge="KEMBA")["results"]
    ] == ["SHP-TOWER-SEA"]
    # Rows come back newest first; the set is what matters here.
    assert {
        row["reference"] for row in _list(client_for, clearance_stage="packet_received")["results"]
    } == {"SHP-TOWER-SEA", "SHP-TOWER-AIR"}
    assert [row["reference"] for row in _list(client_for, search="MSKU9048210")["results"]] == [
        "SHP-TOWER-SEA"
    ]
    assert [row["reference"] for row in _list(client_for, search="Mombasa Traders")["results"]] == [
        "SHP-TOWER-AIR"
    ]
    assert _list(client_for, search="nothing-matches-this")["results"] == []
    assert sea.pk != air.pk


@pytest.mark.django_db
def test_search_reaches_into_extracted_document_values(client_for, broker):
    shipment = _shipment(broker, "SHP-TOWER-EXTRACTED")
    create_document(
        shipment,
        "commercial_invoice",
        {"hs_code": "8471500000", "invoice_number": "INV-2026-0472"},
    )

    found = _list(client_for, search="INV-2026-0472")
    assert [row["reference"] for row in found["results"]] == ["SHP-TOWER-EXTRACTED"]


@pytest.mark.django_db
def test_pagination_pages_through_rows(client_for, broker):
    for index in range(12):
        _shipment(broker, f"SHP-TOWER-PAGE-{index:02d}")

    first = _list(client_for, page_size=10)
    assert first["pagination"]["count"] == 12
    assert first["pagination"]["total_pages"] == 2
    assert first["pagination"]["showing_from"] == 1
    assert first["pagination"]["showing_to"] == 10
    assert len(first["results"]) == 10

    second = _list(client_for, page_size=10, page=2)
    assert second["pagination"]["showing_from"] == 11
    assert second["pagination"]["showing_to"] == 12
    assert len(second["results"]) == 2
    assert set(row["reference"] for row in first["results"]).isdisjoint(
        row["reference"] for row in second["results"]
    )

    beyond = _list(client_for, page_size=10, page=9)
    assert beyond["pagination"]["page"] == 2


@pytest.mark.django_db
def test_invalid_list_parameters_are_rejected(client_for, broker):
    assert client_for.get(reverse("shipment-list"), {"status": "everything"}).status_code == 400
    assert client_for.get(reverse("shipment-list"), {"page_size": 7}).status_code == 400
    assert client_for.get(reverse("shipment-list"), {"page": 0}).status_code == 400
    assert (
        client_for.get(reverse("shipment-list"), {"transport_mode": "hyperloop"}).status_code == 400
    )
    assert (
        client_for.get(reverse("shipment-list"), {"clearance_stage": "nowhere"}).status_code == 400
    )
    assert broker.is_active


@pytest.mark.django_db
def test_summary_counts_the_buckets_under_the_secondary_filters(client_for, broker):
    _shipment(broker, "SHP-TOWER-SUMMARY-SEA", transport_mode="sea")
    _shipment(broker, "SHP-TOWER-SUMMARY-AIR", transport_mode="air")

    assert _summary(client_for)["all_active"] == 2
    assert _summary(client_for, transport_mode="air")["all_active"] == 1


@pytest.mark.django_db
def test_export_returns_csv_for_the_filtered_bucket(client_for, broker):
    ready = _shipment(broker, "SHP-TOWER-EXPORT-READY")
    build_bundle(ready)
    _checked(client_for, ready)
    _shipment(broker, "SHP-TOWER-EXPORT-BARE")

    response = client_for.get(reverse("shipment-export"), {"status": "missing_paperwork"})
    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/csv")
    assert "attachment" in response["Content-Disposition"]

    rows = list(csv.reader(io.StringIO(response.content.decode())))
    assert rows[0][0] == "Reference"
    assert [row[0] for row in rows[1:]] == ["SHP-TOWER-EXPORT-BARE"]
    assert rows[1][-1] == "no"


@pytest.mark.django_db
def test_ingest_creates_a_shipment_uploads_the_packet_and_audits_it(client_for, broker):
    files = [
        (
            "commercial_invoice",
            SimpleUploadedFile(
                "commercial_invoice_good.pdf",
                (FIXTURE_DIR / "commercial_invoice_good.pdf").read_bytes(),
                content_type="application/pdf",
            ),
        ),
        (
            "packing_list",
            SimpleUploadedFile(
                "packing_list_good.pdf",
                (FIXTURE_DIR / "packing_list_good.pdf").read_bytes(),
                content_type="application/pdf",
            ),
        ),
    ]
    payload = {
        "importer_name": "Nairobi Retail Ltd",
        "transport_mode": "sea",
        "port_of_discharge": "KEMBA",
        "incoterm": "FOB",
        "ata_date": "2026-12-01",
        "document_types": [document_type for document_type, _file in files],
        "files": [upload for _document_type, upload in files],
    }
    response = client_for.post(reverse("shipment-ingest"), payload, format="multipart")
    assert response.status_code == 201, response.data

    shipment = Shipment.objects.get(pk=response.data["shipment"]["id"])
    assert shipment.reference.startswith("SHP-")
    assert shipment.free_days_allowed == 4
    assert shipment.documents.count() == 2
    assert response.data["documents_uploaded"] == 2
    assert response.data["shipment"]["audit_status"]["has_check"] is True
    assert response.data["check_run"]["passed"] is False
    assert response.data["shipment"]["audit_status"]["missing_document_types"] == ["bill_of_lading"]


@pytest.mark.django_db
def test_ingest_with_defer_check_returns_extraction_without_running_the_audit(
    client_for, broker
):
    payload = {
        "importer_name": "Nairobi Retail Ltd",
        "document_types": ["commercial_invoice"],
        "files": [
            SimpleUploadedFile(
                "invoice.pdf",
                (FIXTURE_DIR / "commercial_invoice_good.pdf").read_bytes(),
                content_type="application/pdf",
            )
        ],
    }
    response = client_for.post(
        reverse("shipment-ingest") + "?defer_check=true", payload, format="multipart"
    )
    assert response.status_code == 201, response.data
    assert response.data["check_run"] is None
    assert response.data["documents_uploaded"] == 1
    assert response.data["shipment"]["audit_status"]["has_check"] is False
    assert response.data["shipment"]["documents"][0]["latest_extraction"] is not None


@pytest.mark.django_db
def test_ingest_matches_every_file_with_its_document_type(client_for, broker):
    payload = {
        "importer_name": "Nairobi Retail Ltd",
        "document_types": ["commercial_invoice"],
        "files": [
            SimpleUploadedFile(
                "invoice.pdf",
                (FIXTURE_DIR / "commercial_invoice_good.pdf").read_bytes(),
                content_type="application/pdf",
            ),
            SimpleUploadedFile(
                "packing.pdf",
                (FIXTURE_DIR / "packing_list_good.pdf").read_bytes(),
                content_type="application/pdf",
            ),
        ],
    }
    response = client_for.post(reverse("shipment-ingest"), payload, format="multipart")
    assert response.status_code == 400
    assert "document_types" in response.data
    assert Shipment.objects.count() == 0


@pytest.mark.django_db
def test_ingest_rejects_non_pdf_queues(client_for, broker):
    payload = {
        "importer_name": "Nairobi Retail Ltd",
        "document_types": ["commercial_invoice"],
        "files": [SimpleUploadedFile("scan.png", b"\x89PNG\r\n", content_type="image/png")],
    }
    response = client_for.post(reverse("shipment-ingest"), payload, format="multipart")
    assert response.status_code == 400
    assert "Only PDF intake" in str(response.data)
    assert Shipment.objects.count() == 0


@pytest.mark.django_db
def test_ingest_rejects_a_duplicate_reference(client_for, broker):
    _shipment(broker, "SHP-TOWER-TAKEN")
    payload = {
        "importer_name": "Nairobi Retail Ltd",
        "reference": "SHP-TOWER-TAKEN",
        "document_types": ["commercial_invoice"],
        "files": [
            SimpleUploadedFile(
                "invoice.pdf",
                (FIXTURE_DIR / "commercial_invoice_good.pdf").read_bytes(),
                content_type="application/pdf",
            )
        ],
    }
    response = client_for.post(reverse("shipment-ingest"), payload, format="multipart")
    assert response.status_code == 400
    assert "reference" in response.data


@pytest.mark.django_db
def test_control_tower_requires_authentication(db):
    user = get_user_model().objects.create_user(username="tower-anon", password="x")
    _shipment(user, "SHP-TOWER-ANON")
    anonymous = APIClient()

    assert anonymous.get(reverse("shipment-list")).status_code in {401, 403}
    assert anonymous.get(reverse("shipment-summary")).status_code in {401, 403}
    assert anonymous.get(reverse("shipment-export")).status_code in {401, 403}


@pytest.mark.django_db
def test_control_tower_is_tenant_scoped(client_for, broker):
    owner = get_user_model().objects.create_user(username="tower-owner", password="x")
    owner_client = APIClient()
    owner_client.force_authenticate(user=owner)
    _shipment(owner, "SHP-TOWER-FOREIGN")
    _shipment(broker, "SHP-TOWER-MINE")

    body = _list(client_for)
    assert [row["reference"] for row in body["results"]] == ["SHP-TOWER-MINE"]
    assert _summary(client_for)["all_active"] == 1
    assert b"SHP-TOWER-FOREIGN" not in client_for.get(reverse("shipment-export")).content


@pytest.mark.django_db
def test_importer_client_filter_scopes_the_register_summary_and_export(client_for, broker):
    from apps.accounts.models import ImporterClient
    from apps.accounts.services import create_workspace_for_user

    workspace = create_workspace_for_user(broker, "Tower Desk")
    alpha = ImporterClient.objects.create(
        workspace=workspace, name="Alpha Imports", created_by=broker
    )
    beta = ImporterClient.objects.create(
        workspace=workspace, name="Beta Traders", created_by=broker
    )
    _shipment(broker, "SHP-FILTER-ALPHA", importer_client=alpha)
    _shipment(broker, "SHP-FILTER-BETA", importer_client=beta)

    body = _list(client_for, importer_client=alpha.pk)
    assert [row["reference"] for row in body["results"]] == ["SHP-FILTER-ALPHA"]
    assert body["filters"]["importer_client"] == str(alpha.pk)

    summary = client_for.get(reverse("shipment-summary"), {"importer_client": alpha.pk})
    assert summary.data["counts"]["all_active"] == 1

    export = client_for.get(reverse("shipment-export"), {"importer_client": alpha.pk})
    assert b"SHP-FILTER-ALPHA" in export.content
    assert b"SHP-FILTER-BETA" not in export.content

    invalid = client_for.get(reverse("shipment-list"), {"importer_client": "alpha"})
    assert invalid.status_code == 400


@pytest.mark.django_db
def test_facets_lists_only_values_present_in_the_register(client_for, broker):
    _shipment(broker, "SHP-FACET-SEA", transport_mode="sea", port_of_discharge="KEMBA")
    _shipment(broker, "SHP-FACET-AIR", transport_mode="air", port_of_discharge="HKHKG")

    response = client_for.get(reverse("shipment-facets"))

    assert response.status_code == 200
    assert {row["code"] for row in response.data["ports_of_discharge"]} == {"KEMBA", "HKHKG"}
    assert {row["value"] for row in response.data["transport_modes"]} == {"sea", "air"}
    assert all(row["shipments"] == 1 for row in response.data["ports_of_discharge"])
    assert all(row["label"] for row in response.data["clearance_stages"])
