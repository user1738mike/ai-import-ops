"""API tests for append-only document review and live compliance refreshes."""

from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.documents.models import Document, DocumentFieldVerification
from apps.shipments.models import CheckRun, Shipment

FIXTURE_DIR = Path(__file__).parent / "fixtures"
DOCUMENT_FIXTURES = (
    ("commercial_invoice", "commercial_invoice_good.pdf"),
    ("packing_list", "packing_list_good.pdf"),
    ("export_declaration", "export_declaration_good.pdf"),
    ("bill_of_lading", "draft_bl_good.pdf"),
    ("freight_invoice", "freight_invoice_good.pdf"),
)


@pytest.fixture
def review_user(db):
    return get_user_model().objects.create_user(
        username="document-reviewer",
        password="test-password",
    )


@pytest.fixture
def review_client(review_user):
    client = APIClient()
    client.force_authenticate(user=review_user)
    return client


@pytest.fixture(autouse=True)
def disable_llm_by_default(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(review_user, reference="SHP-REVIEW-001"):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        created_by=review_user,
    )


def _upload(client, shipment, document_type, filename):
    upload = SimpleUploadedFile(
        filename,
        (FIXTURE_DIR / filename).read_bytes(),
        content_type="application/pdf",
    )
    response = client.post(
        reverse("shipment-document-upload", kwargs={"shipment_id": shipment.pk}),
        {"document_type": document_type, "file": upload},
        format="multipart",
    )
    assert response.status_code == 201, response.data
    return Document.objects.get(pk=response.data["id"])


@pytest.mark.django_db
def test_scanned_manual_entry_correction_enters_live_check_and_clears_unextractable(
    review_client,
    review_user,
):
    shipment = _shipment(review_user)
    document = _upload(
        review_client,
        shipment,
        "commercial_invoice",
        "commercial_invoice_scanned.pdf",
    )
    check_url = reverse("shipment-check", kwargs={"shipment_id": shipment.pk})
    before = review_client.post(check_url, {}, format="json")
    assert before.status_code == 201
    assert before.data["result"]["unextractable_documents"] == ["commercial_invoice"]

    response = review_client.post(
        reverse(
            "document-field-correct",
            kwargs={"document_id": document.pk, "field_name": "hs_code"},
        ),
        {"verified_value": "8471500000", "reason": "Read from the source scan."},
        format="json",
    )

    assert response.status_code == 201, response.data
    event = response.data["verification"]
    assert event["status"] == "overridden"
    assert event["verified_value"] == "8471500000"
    assert event["reviewed_by"] == review_user.pk
    assert event["reviewed_at"]
    assert event["reason"] == "Read from the source scan."
    assert response.data["check_run"]["id"] != before.data["id"]
    assert response.data["check_run"]["result"]["unextractable_documents"] == []
    assert (
        response.data["check_run"]["result"]["field_values"]["commercial_invoice"]["hs_code"]
        == "8471500000"
    )


@pytest.mark.django_db
def test_confirmation_is_audited_and_refreshes_latest_compliance_check(review_client, review_user):
    shipment = _shipment(review_user, "SHP-REVIEW-CONFIRM")
    document = _upload(
        review_client,
        shipment,
        "commercial_invoice",
        "commercial_invoice_good.pdf",
    )
    check_url = reverse("shipment-check", kwargs={"shipment_id": shipment.pk})
    before = review_client.post(check_url, {}, format="json")

    response = review_client.post(
        reverse(
            "document-field-confirm",
            kwargs={"document_id": document.pk, "field_name": "hs_code"},
        ),
        {},
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["verification"]["status"] == "confirmed"
    assert response.data["verification"]["reviewed_by"] == review_user.pk
    assert response.data["check_run"]["id"] != before.data["id"]
    assert CheckRun.objects.filter(shipment=shipment).count() == 2


@pytest.mark.django_db
def test_discrepancy_override_requires_reason_and_moves_ready_state(review_client, review_user):
    shipment = _shipment(review_user, "SHP-REVIEW-OVERRIDE")
    documents = {
        document_type: _upload(review_client, shipment, document_type, filename)
        for document_type, filename in DOCUMENT_FIXTURES
    }
    invoice = documents["commercial_invoice"]
    export = documents["export_declaration"]
    extraction = export.extraction_runs.first()
    fields = dict(extraction.fields)
    fields["hs_code"] = {**fields["hs_code"], "value": "1234567890"}
    extraction.fields = fields
    extraction.save(update_fields=("fields",))

    initial = review_client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert initial.status_code == 201
    assert initial.data["passed"] is False

    override_url = reverse(
        "document-field-override",
        kwargs={"document_id": export.pk, "field_name": "hs_code"},
    )
    missing_reason = review_client.post(
        override_url,
        {"verified_value": "8471500000", "reason": "  "},
        format="json",
    )
    assert missing_reason.status_code == 400

    invoice_value = invoice.extraction_runs.first().fields["hs_code"]["value"]
    overridden = review_client.post(
        override_url,
        {"verified_value": invoice_value, "reason": "Confirmed against invoice."},
        format="json",
    )
    assert overridden.status_code == 201, overridden.data
    assert overridden.data["check_run"]["passed"] is True
    assert overridden.data["verification"]["reviewed_by"] == review_user.pk
    assert overridden.data["verification"]["reason"] == "Confirmed against invoice."

    status_response = review_client.get(
        reverse("shipment-compliance-status", kwargs={"shipment_id": shipment.pk})
    )
    assert status_response.status_code == 200, status_response.data
    assert status_response.data["ready_for_lodgement"] is True
    assert not status_response.data["discrepancies"]
    assert all(not item["missing"] for item in status_response.data["missing_document_checklist"])
    assert DocumentFieldVerification.objects.filter(
        document=export,
        field_name="hs_code",
        reason="Confirmed against invoice.",
    ).exists()


@pytest.mark.django_db
def test_compliance_status_is_tenant_scoped(review_client, review_user):
    shipment = _shipment(review_user, "SHP-REVIEW-PRIVATE")
    other_user = get_user_model().objects.create_user(
        username="different-reviewer",
        password="test-password",
    )
    other_client = APIClient()
    other_client.force_authenticate(user=other_user)

    response = other_client.get(
        reverse("shipment-compliance-status", kwargs={"shipment_id": shipment.pk})
    )
    assert response.status_code == 404


@pytest.mark.django_db
def test_document_file_stream_is_authenticated_and_tenant_scoped(
    review_client,
    review_user,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(review_user, "SHP-REVIEW-PDF")
    document = _upload(
        review_client,
        shipment,
        "commercial_invoice",
        "commercial_invoice_good.pdf",
    )

    response = review_client.get(reverse("document-file", kwargs={"document_id": document.pk}))
    assert response.status_code == 200
    assert response["Content-Type"] == "application/pdf"
    assert response["X-Content-Type-Options"] == "nosniff"
    assert b"inline" in response["Content-Disposition"].encode()

    other_user = get_user_model().objects.create_user(
        username="file-access-outsider",
        password="test-password",
    )
    other_client = APIClient()
    other_client.force_authenticate(user=other_user)
    denied = other_client.get(reverse("document-file", kwargs={"document_id": document.pk}))
    assert denied.status_code == 404
