"""API tests for PDF uploads and persisted extraction provenance."""

import hashlib
from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.documents.models import Document, ExtractionRun
from apps.shipments.models import Shipment

FIXTURE_DIR = Path(__file__).parent / "fixtures"


@pytest.fixture
def api_user(db):
    return get_user_model().objects.create_user(
        username="document-importer",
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


@pytest.mark.django_db
def test_upload_runs_extraction_and_persists_source_and_provenance(
    api_client,
    api_user,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    shipment = Shipment.objects.create(
        reference="SHP-UPLOAD-001",
        importer_name="Nairobi Retail Ltd",
        created_by=api_user,
    )
    filename = "commercial_invoice_good.pdf"
    upload = SimpleUploadedFile(
        filename,
        (FIXTURE_DIR / filename).read_bytes(),
        content_type="application/pdf",
    )

    response = api_client.post(
        reverse("document-upload"),
        {
            "shipment": shipment.pk,
            "document_type": "commercial_invoice",
            "file": upload,
        },
        format="multipart",
    )

    assert response.status_code == 201, response.data
    document = Document.objects.get(pk=response.data["id"])
    extraction = ExtractionRun.objects.get(document=document)
    hs_code = extraction.fields["hs_code"]
    assert document.file.name.endswith(filename)
    assert document.file_hash == hashlib.sha256(
        (FIXTURE_DIR / filename).read_bytes()
    ).hexdigest()
    assert extraction.extractor_used == "fallback"
    assert hs_code["value"] == "8471500000"
    assert hs_code["source_snippet"]
    assert hs_code["page_number"] >= 1
    assert response.data["latest_extraction"]["fields"]["hs_code"] == hs_code


@pytest.mark.django_db
def test_scanned_upload_persists_manual_entry_state(
    api_client,
    api_user,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    shipment = Shipment.objects.create(
        reference="SHP-UPLOAD-002",
        importer_name="Nairobi Retail Ltd",
        created_by=api_user,
    )
    filename = "commercial_invoice_scanned.pdf"
    upload = SimpleUploadedFile(
        filename,
        (FIXTURE_DIR / filename).read_bytes(),
        content_type="application/pdf",
    )

    response = api_client.post(
        reverse("document-upload"),
        {
            "shipment": shipment.pk,
            "document_type": "commercial_invoice",
            "file": upload,
        },
        format="multipart",
    )

    assert response.status_code == 201, response.data
    extraction = ExtractionRun.objects.get(document_id=response.data["id"])
    assert extraction.extractor_used == "manual"
    assert extraction.fields["hs_code"]["value"] is None
    assert extraction.errors


@pytest.mark.django_db
def test_upload_rejects_non_pdf_file(api_client, api_user):
    shipment = Shipment.objects.create(
        reference="SHP-UPLOAD-003",
        importer_name="Nairobi Retail Ltd",
        created_by=api_user,
    )
    upload = SimpleUploadedFile("invoice.txt", b"not a PDF", content_type="text/plain")

    response = api_client.post(
        reverse("document-upload"),
        {
            "shipment": shipment.pk,
            "document_type": "commercial_invoice",
            "file": upload,
        },
        format="multipart",
    )

    assert response.status_code == 400
    assert Document.objects.count() == 0
