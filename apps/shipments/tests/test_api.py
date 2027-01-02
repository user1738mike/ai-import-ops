"""API tests for shipment creation and persisted compliance checks."""

from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import (
    ImporterClient,
    UserProfile,
    Workspace,
    WorkspaceMembership,
)
from apps.documents.extractors.base import ExtractionResult, FieldExtraction
from apps.documents.models import Document, ExtractionRun
from apps.shipments.models import CheckRun, Shipment

FIXTURE_DIR = Path(__file__).parents[2] / "documents" / "tests" / "fixtures"
DOCUMENT_FIXTURES = (
    ("commercial_invoice", "commercial_invoice_good.pdf"),
    ("packing_list", "packing_list_good.pdf"),
    ("export_declaration", "export_declaration_good.pdf"),
    ("bill_of_lading", "draft_bl_good.pdf"),
    ("freight_invoice", "freight_invoice_good.pdf"),
)


@pytest.fixture
def api_user(db):
    return get_user_model().objects.create_user(
        username="api-importer",
        password="test-password",
    )


@pytest.fixture
def api_client(api_user):
    client = APIClient()
    client.force_authenticate(user=api_user)
    return client


@pytest.fixture(autouse=True)
def disable_llm_by_default(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(client: APIClient, reference: str = "SHP-API-001") -> dict:
    response = client.post(
        reverse("shipment-list"),
        {"reference": reference, "importer_name": "Nairobi Retail Ltd"},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response.data


def _upload_fixture(
    client: APIClient,
    shipment_id: int,
    document_type: str,
    filename: str,
) -> dict:
    file_path = FIXTURE_DIR / filename
    upload = SimpleUploadedFile(
        filename,
        file_path.read_bytes(),
        content_type="application/pdf",
    )
    response = client.post(
        reverse("shipment-document-upload", kwargs={"shipment_id": shipment_id}),
        {
            "document_type": document_type,
            "file": upload,
        },
        format="multipart",
    )
    assert response.status_code == 201, response.data
    return response.data


@pytest.mark.django_db
def test_create_shipment_persists_reference_and_importer(api_client):
    response = api_client.post(
        reverse("shipment-list"),
        {"reference": "SHP-001", "importer_name": "Test Importer"},
        format="json",
    )

    assert response.status_code == 201
    assert Shipment.objects.get(pk=response.data["id"]).reference == "SHP-001"
    assert response.data["importer_name"] == "Test Importer"


@pytest.mark.django_db
def test_shipment_api_normalizes_incoterm_and_applies_known_route_free_days(api_client):
    invalid_port = api_client.post(
        reverse("shipment-list"),
        {
            "reference": "SHP-INVALID-PORT",
            "importer_name": "Test Importer",
            "transport_mode": "sea",
            "port_of_discharge": "kemba",
        },
        format="json",
    )
    assert invalid_port.status_code == 400

    response = api_client.post(
        reverse("shipment-list"),
        {
            "reference": "SHP-ROUTE-DEFAULT",
            "importer_name": "Test Importer",
            "transport_mode": "sea",
            "port_of_discharge": "KEMBA",
            "incoterm": "fob",
        },
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["incoterm"] == "FOB"
    assert response.data["free_days_allowed"] == 4


@pytest.mark.django_db
def test_patch_shipment_updates_routing_metadata(api_client, api_user):
    """PATCH edits shipment-level metadata after creation (Edit shipment UI)."""
    shipment = _shipment(api_client, "SHP-API-PATCH")
    workspace = Workspace.objects.create(name="Patch workspace", created_by=api_user)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=api_user, role=WorkspaceMembership.Role.OWNER
    )
    UserProfile.objects.create(
        user=api_user, company_name=workspace.name, default_workspace=workspace
    )
    client = ImporterClient.objects.create(
        workspace=workspace,
        name="Coastal Importers Ltd",
        tax_id="P051234567X",
        created_by=api_user,
    )
    Shipment.objects.filter(pk=shipment["id"]).update(workspace=workspace)

    response = api_client.patch(
        reverse("shipment-detail", kwargs={"pk": shipment["id"]}),
        {
            "importer_name": "Coastal Importers Ltd",
            "importer_client": client.pk,
            "bill_or_awb_number": "MSKU9048211",
            "transport_mode": "sea",
            "incoterm": "cif",
            "port_of_loading": "CNSHA",
            "port_of_discharge": "KEMBA",
            "ata_date": "2027-01-05",
            "free_days_allowed": 6,
            "daily_demurrage_rate": "1250.00",
        },
        format="json",
    )

    assert response.status_code == 200, response.data
    assert response.data["importer_name"] == "Coastal Importers Ltd"
    assert response.data["importer_client"] == client.pk
    assert response.data["bill_or_awb_number"] == "MSKU9048211"
    assert response.data["transport_mode"] == "sea"
    assert response.data["incoterm"] == "CIF"
    assert response.data["port_of_loading"] == "CNSHA"
    assert response.data["port_of_discharge"] == "KEMBA"
    assert response.data["ata_date"] == "2027-01-05"
    assert response.data["free_days_allowed"] == 6
    assert response.data["daily_demurrage_rate"] == "1250.00"

    cleared = api_client.patch(
        reverse("shipment-detail", kwargs={"pk": shipment["id"]}),
        {"daily_demurrage_rate": None, "bill_or_awb_number": ""},
        format="json",
    )
    assert cleared.status_code == 200, cleared.data
    assert cleared.data["daily_demurrage_rate"] is None
    assert cleared.data["bill_or_awb_number"] == ""
    assert cleared.data["importer_name"] == "Coastal Importers Ltd"


@pytest.mark.django_db
def test_shipment_apis_require_authentication_and_scope_to_owner(api_client):
    shipment = _shipment(api_client, "SHP-API-OWNER")
    other_user = get_user_model().objects.create_user(
        username="other-importer",
        password="test-password",
    )
    other_client = APIClient()
    other_client.force_authenticate(user=other_user)

    assert other_client.get(reverse("shipment-list")).data["results"] == []
    assert (
        other_client.get(reverse("shipment-detail", kwargs={"pk": shipment["id"]})).status_code
        == 404
    )
    assert (
        other_client.post(
            reverse("shipment-check", kwargs={"shipment_id": shipment["id"]}),
            {},
            format="json",
        ).status_code
        == 404
    )
    fixture_path = FIXTURE_DIR / "commercial_invoice_good.pdf"
    upload_response = other_client.post(
        reverse("shipment-document-upload", kwargs={"shipment_id": shipment["id"]}),
        {
            "document_type": "commercial_invoice",
            "file": SimpleUploadedFile(
                fixture_path.name,
                fixture_path.read_bytes(),
                content_type="application/pdf",
            ),
        },
        format="multipart",
    )
    assert upload_response.status_code == 404
    assert other_client.get(reverse("check-run-list")).data == []
    assert APIClient().get(reverse("shipment-list")).status_code == 403


@pytest.mark.django_db
def test_upload_creates_document_and_extraction_run(api_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client, "SHP-API-UPLOAD")
    uploaded = _upload_fixture(
        api_client,
        shipment["id"],
        "commercial_invoice",
        "commercial_invoice_good.pdf",
    )

    document = Document.objects.get(pk=uploaded["id"])
    extraction = ExtractionRun.objects.get(document=document)
    assert document.document_type == "commercial_invoice"
    assert document.file_hash
    assert extraction.fields["hs_code"]["value"] == "8471500000"


@pytest.mark.django_db
def test_upload_rejects_non_pdf(api_client):
    shipment = _shipment(api_client, "SHP-API-TXT")
    response = api_client.post(
        reverse("shipment-document-upload", kwargs={"shipment_id": shipment["id"]}),
        {
            "document_type": "commercial_invoice",
            "file": SimpleUploadedFile("invoice.txt", b"not a PDF"),
        },
        format="multipart",
    )

    assert response.status_code == 400
    assert "PDF only" in str(response.data["file"])
    assert Document.objects.count() == 0


@pytest.mark.django_db
def test_upload_requires_document_type(api_client):
    shipment = _shipment(api_client, "SHP-API-NO-TYPE")
    pdf_path = FIXTURE_DIR / "commercial_invoice_good.pdf"
    response = api_client.post(
        reverse("shipment-document-upload", kwargs={"shipment_id": shipment["id"]}),
        {"file": SimpleUploadedFile(pdf_path.name, pdf_path.read_bytes())},
        format="multipart",
    )

    assert response.status_code == 400
    assert "document_type" in response.data
    assert Document.objects.count() == 0


@pytest.mark.django_db
def test_check_run_persists_rules_documents_values_and_result(
    api_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client)
    uploaded = [
        _upload_fixture(api_client, shipment["id"], doc_type, filename)
        for doc_type, filename in DOCUMENT_FIXTURES
    ]
    ExtractionRun.objects.create(
        document_id=uploaded[0]["id"],
        extractor_used="manual",
        fields={"hs_code": {"value": "untrusted"}},
        errors=["failed re-extraction"],
    )

    check_url = reverse(
        "shipment-check",
        kwargs={"shipment_id": shipment["id"]},
    )
    response = api_client.post(check_url, {}, format="json")

    assert response.status_code == 201, response.data
    assert response.data["passed"] is True
    assert response.data["rules_version"] == "acd_v1"
    assert response.data["result"]["extraction_run_ids"]["commercial_invoice"] == (
        uploaded[0]["latest_extraction"]["id"]
    )
    # The packing list is not part of the ACD input set, so the checker does
    # not consume its extraction run even though it is filed on the shipment.
    assert set(response.data["result"]["input_documents"].values()) == {
        str(item["id"]) for item in uploaded if item["document_type"] != "packing_list"
    }
    assert response.data["result"]["field_values"]["commercial_invoice"]["hs_code"] == "8471500000"
    assert response.data["result"]["field_results"]
    assert "field_results" not in response.data
    check_run = CheckRun.objects.get(pk=response.data["id"])
    assert check_run.shipment_id == shipment["id"]
    assert check_run.documents.count() == 4  # ACD input set excludes the packing list
    assert Document.objects.filter(shipment_id=shipment["id"]).count() == 5
    assert ExtractionRun.objects.filter(document__shipment_id=shipment["id"]).count() == 6
    assert len(check_run.document_set_hash) == 64

    repeated_response = api_client.post(check_url, {}, format="json")
    assert repeated_response.status_code == 201
    assert repeated_response.data["id"] == response.data["id"]
    assert CheckRun.objects.filter(shipment_id=shipment["id"]).count() == 1

    latest_response = api_client.get(check_url)
    assert latest_response.status_code == 200
    assert latest_response.data["id"] == response.data["id"]
    shipment_response = api_client.get(reverse("shipment-detail", kwargs={"pk": shipment["id"]}))
    assert shipment_response.status_code == 200
    assert len(shipment_response.data["documents"]) == 5
    assert shipment_response.data["latest_check"]["id"] == response.data["id"]


@pytest.mark.django_db
def test_check_run_reports_mismatched_extracted_field(
    api_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client, "SHP-API-MISMATCH")
    for document_type, filename in DOCUMENT_FIXTURES:
        _upload_fixture(api_client, shipment["id"], document_type, filename)

    settings.AI_API_KEY = "test-key"

    def mock_llm_extract(_extractor, document_key, _pages, document_id):
        values = {
            "hs_code": "8471500000",
            "product_name": "ETIMS INCOTEX 172",
            "value": "15000.00",
            "currency": "USD",
            "weight": "1200.00",
        }
        fields = {
            name: FieldExtraction(
                value=value,
                confidence=Decimal("0.99"),
                page_number=1,
                document_id=document_id,
                source_snippet=f"{name}: {value}",
            )
            for name, value in values.items()
        }
        return ExtractionResult(
            document_key=document_key,
            document_id=document_id,
            fields=fields,
        )

    with patch(
        "apps.documents.extractors.llm_extractor.LlmExtractor.extract",
        autospec=True,
        side_effect=mock_llm_extract,
    ) as llm_extract:
        _upload_fixture(
            api_client,
            shipment["id"],
            "export_declaration",
            "export_declaration_good.pdf",
        )
        response = api_client.post(
            reverse(
                "shipment-check",
                kwargs={"shipment_id": shipment["id"]},
            ),
            {},
            format="json",
        )

    assert llm_extract.call_count == 1
    assert response.status_code == 201, response.data
    assert response.data["passed"] is False
    product_result = next(
        field
        for field in response.data["result"]["field_results"]
        if field["field_name"] == "product_name"
    )
    assert any(
        set(failure["documents"]) == {"commercial_invoice", "export_declaration"}
        and failure["values"]["export_declaration"] == "ETIMS INCOTEX 172"
        for failure in product_result["failures"]
    )


@pytest.mark.django_db
def test_check_run_records_failure_for_incomplete_documents(api_client):
    shipment = _shipment(api_client, "SHP-API-002")

    response = api_client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment["id"]}),
        data={},
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["passed"] is False
    assert response.data["result"]["missing_documents"]
    assert CheckRun.objects.get(pk=response.data["id"]).passed is False


@pytest.mark.django_db
def test_check_run_endpoint_returns_the_newest_audit(api_client, settings, tmp_path):
    """Re-auditing a file leaves several runs; GET must not raise MultipleObjects."""
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client, "SHP-API-RECHECK")
    check_url = reverse("shipment-check", kwargs={"shipment_id": shipment["id"]})

    assert api_client.get(check_url).status_code == 404
    first = api_client.post(check_url, {}, format="json")
    assert first.status_code == 201, first.data

    # An audit is a snapshot, so an older run stays on the record.
    shipment_row = Shipment.objects.get(pk=shipment["id"])
    second = CheckRun.objects.create(
        shipment=shipment_row,
        rules_version=first.data["rules_version"],
        document_set_hash="1" * 64,
        passed=False,
        result={},
    )

    response = api_client.get(check_url)

    assert response.status_code == 200, response.data
    assert response.data["id"] == second.pk


@pytest.mark.django_db
def test_check_run_reports_missing_document(api_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client, "SHP-API-MISSING")
    for document_type, filename in DOCUMENT_FIXTURES:
        if document_type != "freight_invoice":
            _upload_fixture(api_client, shipment["id"], document_type, filename)

    response = api_client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment["id"]}),
        {},
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["passed"] is False
    assert "freight_invoice" in response.data["result"]["missing_documents"]


@pytest.mark.django_db
def test_check_run_marks_uploaded_document_without_valid_extraction_unextractable(
    api_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client, "SHP-API-007")
    check_url = reverse("shipment-check", kwargs={"shipment_id": shipment["id"]})
    missing_response = api_client.post(check_url, {}, format="json")
    assert missing_response.status_code == 201
    assert missing_response.data["result"]["unextractable_documents"] == []

    _upload_fixture(
        api_client,
        shipment["id"],
        "commercial_invoice",
        "commercial_invoice_scanned.pdf",
    )

    response = api_client.post(check_url, {}, format="json")

    assert response.status_code == 201, response.data
    assert response.data["id"] != missing_response.data["id"]
    assert response.data["passed"] is False
    assert response.data["result"]["unextractable_documents"] == ["commercial_invoice"]
    assert "commercial_invoice" in response.data["result"]["missing_documents"]
    assert "commercial_invoice" not in response.data["result"]["extraction_run_ids"]
    assert CheckRun.objects.get(pk=response.data["id"]).documents.count() == 1
    assert CheckRun.objects.filter(shipment_id=shipment["id"]).count() == 2


@pytest.mark.django_db
def test_partially_valid_manual_run_is_selected(api_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(api_client, "SHP-API-008")
    document = _upload_fixture(
        api_client,
        shipment["id"],
        "commercial_invoice",
        "commercial_invoice_good.pdf",
    )
    manual_run = ExtractionRun.objects.create(
        document_id=document["id"],
        extractor_used="manual",
        fields={
            "hs_code": {
                "value": "8471500000",
                "source_snippet": "HS Code: 8471500000",
                "page_number": 1,
            },
            "product_name": {"value": None},
        },
    )

    response = api_client.post(
        reverse("check-run-list"),
        {"shipment": shipment["id"]},
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["result"]["extraction_run_ids"]["commercial_invoice"] == (manual_run.pk)
    assert response.data["result"]["field_values"]["commercial_invoice"] == {
        "hs_code": "8471500000",
        "product_name": None,
    }


@pytest.mark.django_db
def test_check_run_rejects_unknown_rules_version(api_client):
    shipment = _shipment(api_client, "SHP-API-003")

    response = api_client.post(
        reverse("check-run-list"),
        {"shipment": shipment["id"], "rules_version": "acd_v99"},
        format="json",
    )

    assert response.status_code == 400
    assert CheckRun.objects.count() == 0


@pytest.mark.django_db
def test_check_run_endpoint_cannot_check_another_users_shipment(api_client):
    shipment = _shipment(api_client, "SHP-API-OTHER-OWNER")
    other_user = get_user_model().objects.create_user(
        username="other-checker",
        password="test-password",
    )
    other_client = APIClient()
    other_client.force_authenticate(user=other_user)

    response = other_client.post(
        reverse("check-run-list"),
        {"shipment": shipment["id"]},
        format="json",
    )

    assert response.status_code == 400
    assert CheckRun.objects.count() == 0


@pytest.mark.django_db
def test_shipment_cannot_be_deleted_through_api(api_client):
    shipment = _shipment(api_client, "SHP-API-006")

    response = api_client.delete(reverse("shipment-detail", kwargs={"pk": shipment["id"]}))

    assert response.status_code == 405
    assert Shipment.objects.filter(pk=shipment["id"]).exists()


@pytest.mark.django_db
def test_check_run_only_uses_documents_for_its_shipment(api_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    first_shipment = _shipment(api_client, "SHP-API-004")
    second_shipment = _shipment(api_client, "SHP-API-005")
    _upload_fixture(
        api_client,
        first_shipment["id"],
        "commercial_invoice",
        "commercial_invoice_good.pdf",
    )

    response = api_client.post(
        reverse("check-run-list"),
        {"shipment": second_shipment["id"]},
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["passed"] is False
    assert response.data["result"]["input_documents"] == {}
    assert CheckRun.objects.get(pk=response.data["id"]).documents.count() == 0
