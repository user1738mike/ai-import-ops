"""Manual field entry for scanned or unextractable documents.

A reviewer-typed value is the only way the checker learns anything about a
document it could not read. Every entry is append-only, audited, unit-aware,
and immediately reflected in the shipment's compliance snapshot.
"""

from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.documents.models import Document, DocumentFieldVerification, VerificationStatus
from apps.documents.tests.support import build_bundle, create_document
from apps.shipments.models import Shipment

FIXTURE_DIR = Path(__file__).parent / "fixtures"


@pytest.fixture
def reviewer(db):
    return get_user_model().objects.create_user(
        username="manual-entry-reviewer",
        password="test-password",
    )


@pytest.fixture
def client_for(reviewer):
    client = APIClient()
    client.force_authenticate(user=reviewer)
    return client


@pytest.fixture(autouse=True)
def disable_llm_by_default(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(user, reference="SHP-MANUAL-001", **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        created_by=user,
        **kwargs,
    )


def _upload_scanned(client, shipment, document_type="commercial_invoice"):
    upload = SimpleUploadedFile(
        "commercial_invoice_scanned.pdf",
        (FIXTURE_DIR / "commercial_invoice_scanned.pdf").read_bytes(),
        content_type="application/pdf",
    )
    response = client.post(
        reverse("shipment-document-upload", kwargs={"shipment_id": shipment.pk}),
        {"document_type": document_type, "file": upload},
        format="multipart",
    )
    assert response.status_code == 201, response.data
    return Document.objects.get(pk=response.data["id"])


def _manual(client, document, **payload):
    return client.post(
        reverse("document-field-manual", kwargs={"document_id": document.pk}),
        payload,
        format="json",
    )


def _check(client, shipment):
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response.data


@pytest.mark.django_db
def test_manual_entry_records_audited_value_and_refreshes_the_check(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _upload_scanned(client_for, shipment)
    before = _check(client_for, shipment)
    assert before["result"]["unextractable_documents"] == ["commercial_invoice"]

    response = _manual(
        client_for,
        document,
        field_name="hs_code",
        verified_value="8471500000",
        reason="Read from the scanned customs entry.",
        source_page_number=1,
    )
    assert response.status_code == 201, response.data

    verification = response.data["verification"]
    assert verification["status"] == VerificationStatus.MANUAL
    assert verification["verified_value"] == "8471500000"
    assert verification["reason"] == "Read from the scanned customs entry."
    assert verification["reviewed_by_username"] == "manual-entry-reviewer"
    assert response.data["check_run"]["result"]["unextractable_documents"] == []


@pytest.mark.django_db
def test_manual_entry_requires_a_reason_and_a_value(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _upload_scanned(client_for, shipment)

    missing_reason = _manual(
        client_for,
        document,
        field_name="hs_code",
        verified_value="8471500000",
    )
    assert missing_reason.status_code == 400
    assert "reason" in missing_reason.data

    blank_value = _manual(
        client_for,
        document,
        field_name="hs_code",
        verified_value="   ",
        reason="Nothing legible.",
    )
    assert blank_value.status_code == 400
    assert "verified_value" in blank_value.data
    assert DocumentFieldVerification.objects.count() == 0


@pytest.mark.django_db
def test_manual_entry_rejects_fields_that_do_not_belong_to_the_document(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _upload_scanned(client_for, shipment)
    response = _manual(
        client_for,
        document,
        field_name="insured_value",
        verified_value="100.00",
        reason="Wrong document type for this field.",
    )
    assert response.status_code == 400
    assert "field_name" in response.data


@pytest.mark.django_db
def test_manual_weight_with_a_unit_is_compared_in_kilograms(client_for, reviewer):
    shipment = _shipment(reviewer)
    documents = build_bundle(shipment, {"bill_of_lading": {"weight": None}})
    before = _check(client_for, shipment)
    assert any(
        failure["code"] == "missing_field"
        for failure in before["result"]["failures"]
        if "bill_of_lading" in failure["documents"]
    )

    # 220.462 LB is 99.9999... kg, inside the one-gram reconciliation tolerance.
    response = _manual(
        client_for,
        documents["bill_of_lading"],
        field_name="weight",
        verified_value="220.462",
        unit="lb",
        reason="Bill of lading states pounds; converted for comparison.",
    )
    assert response.status_code == 201, response.data
    assert response.data["verification"]["unit"] == "LB"
    assert response.data["check_run"]["passed"] is True


@pytest.mark.django_db
def test_manual_weight_without_a_unit_still_cannot_be_compared(client_for, reviewer):
    shipment = _shipment(reviewer)
    documents = build_bundle(shipment, {"bill_of_lading": {"weight": None, "weight_unit": None}})
    _check(client_for, shipment)

    response = _manual(
        client_for,
        documents["bill_of_lading"],
        field_name="weight",
        verified_value="100",
        reason="Read the figure but not the unit.",
    )
    assert response.status_code == 201, response.data
    codes = {failure["code"] for failure in response.data["check_run"]["result"]["failures"]}
    assert "missing_weight_unit" in codes
    assert response.data["check_run"]["passed"] is False


@pytest.mark.django_db
def test_correction_surfaces_as_newest_verification_in_shipment_detail(client_for, reviewer):
    """Regression: a saved correction must be what the detail payload shows.

    Confirm first (verified_value = the extracted value), then correct the
    same field: the payload's last ``value`` verification must be the
    correction, and ``verification_status`` must agree.
    """
    shipment = _shipment(reviewer, reference="SHP-MANUAL-CORRECTED")
    documents = build_bundle(shipment, {})
    document = documents["commercial_invoice"]

    confirmed = client_for.post(
        reverse(
            "document-field-confirm",
            kwargs={"document_id": document.pk, "field_name": "value"},
        ),
        {},
        format="json",
    )
    assert confirmed.status_code == 201, confirmed.data

    corrected = client_for.post(
        reverse(
            "document-field-correct",
            kwargs={"document_id": document.pk, "field_name": "value"},
        ),
        {"verified_value": "50000.00", "reason": "Invoice total is 50000.00."},
        format="json",
    )
    assert corrected.status_code == 201, corrected.data
    assert corrected.data["verification"]["verified_value"] == "50000.00"

    detail = client_for.get(reverse("shipment-detail", kwargs={"pk": shipment.pk}))
    assert detail.status_code == 200, detail.data
    payload = next(item for item in detail.data["documents"] if item["id"] == document.pk)
    values = [
        item for item in payload["field_verifications"] if item["field_name"] == "value"
    ]
    assert [item["verified_value"] for item in values][-1] == "50000.00"
    assert values[-1]["status"] == "overridden"
    assert payload["verification_status"]["value"] == "overridden"


@pytest.mark.django_db
def test_manual_weight_rejects_a_unit_the_engine_cannot_convert(client_for, reviewer):
    shipment = _shipment(reviewer)
    documents = build_bundle(shipment, {"bill_of_lading": {"weight": None}})
    _check(client_for, shipment)

    response = _manual(
        client_for,
        documents["bill_of_lading"],
        field_name="weight",
        verified_value="15",
        unit="stone",
        reason="Imperial stone weight from the supplier.",
    )
    assert response.status_code == 400
    assert "unit" in response.data
    assert "LB" in str(response.data["unit"])


@pytest.mark.django_db
def test_correcting_a_weight_carries_its_unit_into_the_check(client_for, reviewer):
    shipment = _shipment(reviewer)
    documents = build_bundle(shipment, {"packing_list": {"weight": "100", "weight_unit": "KG"}})
    _check(client_for, shipment)

    response = client_for.post(
        reverse(
            "document-field-correct",
            kwargs={"document_id": documents["packing_list"].pk, "field_name": "weight"},
        ),
        {"verified_value": "220.462", "unit": "LB", "reason": "Scale ticket is in pounds."},
        format="json",
    )
    assert response.status_code == 201, response.data
    assert response.data["verification"]["unit"] == "LB"
    assert response.data["check_run"]["passed"] is True


@pytest.mark.django_db
def test_manual_entries_are_append_only(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _upload_scanned(client_for, shipment)

    assert (
        _manual(
            client_for,
            document,
            field_name="hs_code",
            verified_value="8471500000",
            reason="First reading.",
        ).status_code
        == 201
    )
    assert (
        _manual(
            client_for,
            document,
            field_name="hs_code",
            verified_value="8471300000",
            reason="Second reading of the same line.",
        ).status_code
        == 201
    )

    entries = DocumentFieldVerification.objects.filter(
        document=document,
        field_name="hs_code",
    ).order_by("pk")
    assert [entry.verified_value for entry in entries] == ["8471500000", "8471300000"]
    assert all(entry.status == VerificationStatus.MANUAL for entry in entries)


@pytest.mark.django_db
def test_manual_entry_is_scoped_to_the_owner(client_for, reviewer):
    owner = get_user_model().objects.create_user(username="manual-owner", password="x")
    owner_client = APIClient()
    owner_client.force_authenticate(user=owner)
    shipment = _shipment(owner, reference="SHP-MANUAL-OTHER")
    document = create_document(shipment, "commercial_invoice", {"hs_code": "8471500000"})

    response = _manual(
        client_for,
        document,
        field_name="hs_code",
        verified_value="8471500000",
        reason="Not my shipment.",
    )
    assert response.status_code == 404
    assert DocumentFieldVerification.objects.count() == 0


@pytest.mark.django_db
def test_manual_entry_requires_authentication(db):
    shipment = _shipment_safely()
    document = create_document(shipment, "commercial_invoice", {"hs_code": "8471500000"})
    response = APIClient().post(
        reverse("document-field-manual", kwargs={"document_id": document.pk}),
        {"field_name": "hs_code", "verified_value": "8471500000", "reason": "Anonymous."},
        format="json",
    )
    assert response.status_code in {401, 403}


def _shipment_safely():
    user = get_user_model().objects.create_user(username="manual-anon-owner", password="x")
    return _shipment(user, reference="SHP-MANUAL-ANON")
