"""Deleting a source document: gone from the file, kept in the trail.

A clerk who files the wrong invoice needs it out of the checklist, the workbench
and the next audit. What must survive is the record that it existed and who
removed it — the workbench audit trail reads it from the shipment payload.
"""

import pytest
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.compliance.models import ConsistencyCheckType, DocumentConsistencyCheck
from apps.documents.models import (
    Document,
    DocumentDeletion,
    DocumentFieldVerification,
    ExtractionRun,
)
from apps.documents.tests.support import build_bundle
from apps.shipments.models import ClearanceStage, Shipment


@pytest.fixture
def reviewer(db):
    return get_user_model().objects.create_user(
        username="document-deleter",
        password="test-password",
    )


@pytest.fixture
def client_for(reviewer):
    client = APIClient()
    client.force_authenticate(user=reviewer)
    return client


def _shipment(user, reference="SHP-DELETE-001", **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        created_by=user,
        **kwargs,
    )


def _filed_document(shipment, document_type="commercial_invoice", filename="invoice.pdf"):
    """A document with real bytes, an extraction run and one review event."""
    document = Document.objects.create(
        shipment=shipment,
        document_type=document_type,
        file=ContentFile(b"%PDF-1.4 test packet", name=f"documents/tests/{filename}"),
        original_filename=filename,
        file_hash="a" * 64,
        uploaded_by=shipment.created_by,
    )
    ExtractionRun.objects.create(
        document=document,
        extractor_used="fallback",
        fields={"value": {"value": "100.00", "page": 1, "confidence": 0.9}},
    )
    DocumentFieldVerification.objects.create(
        document=document,
        field_name="value",
        status="confirmed",
        verified_value="100.00",
        actor=shipment.created_by,
    )
    return document


def _url(document_id: int) -> str:
    return reverse("document-delete", args=[document_id])


def test_delete_removes_the_document_everything_extracted_from_it_and_its_bytes(
    client_for, reviewer
):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment)
    storage, stored_name = document.file.storage, document.file.name
    assert storage.exists(stored_name)

    response = client_for.delete(_url(document.pk))

    assert response.status_code == 200
    assert not Document.objects.filter(pk=document.pk).exists()
    # Nothing describes a file that no longer exists.
    assert not ExtractionRun.objects.filter(document_id=document.pk).exists()
    assert not DocumentFieldVerification.objects.filter(document_id=document.pk).exists()
    assert not storage.exists(stored_name)


def test_the_deletion_carries_the_identity_of_what_was_removed(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment, filename="wrong-invoice.pdf")

    body = client_for.delete(_url(document.pk)).json()

    assert body["document_id"] == document.pk
    assert body["document_type"] == "commercial_invoice"
    assert body["document_type_label"] == "Commercial invoice"
    assert body["original_filename"] == "wrong-invoice.pdf"
    assert body["file_hash"] == "a" * 64
    assert body["deleted_by_username"] == reviewer.username

    record = DocumentDeletion.objects.get(shipment=shipment)
    assert record.document_id == document.pk
    assert record.uploaded_by == reviewer
    assert record.deleted_by == reviewer
    assert record.uploaded_at is not None


def test_the_shipment_payload_exposes_the_removal_for_the_audit_trail(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment)

    client_for.delete(_url(document.pk))
    payload = client_for.get(reverse("shipment-detail", args=[shipment.pk])).json()

    assert [event["document_id"] for event in payload["document_deletions"]] == [document.pk]
    assert payload["documents"] == []


def test_a_reason_is_kept_when_the_caller_gives_one(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment)

    client_for.delete(_url(document.pk), {"reason": "Wrong shipper's invoice"}, format="json")

    assert DocumentDeletion.objects.get(shipment=shipment).reason == "Wrong shipper's invoice"


def test_a_lodged_entry_keeps_its_evidence(client_for, reviewer):
    shipment = _shipment(reviewer, clearance_stage=ClearanceStage.ENTRY_LODGED)
    document = _filed_document(shipment)

    response = client_for.delete(_url(document.pk))

    assert response.status_code == 409
    assert "Entry lodged" in response.json()["detail"]
    assert "Upload the corrected document instead" in response.json()["detail"]
    assert Document.objects.filter(pk=document.pk).exists()
    assert not DocumentDeletion.objects.filter(shipment=shipment).exists()


@pytest.mark.parametrize(
    "stage",
    [ClearanceStage.DUTIES_PAID, ClearanceStage.CUSTOMS_RELEASE, ClearanceStage.GATE_OUT],
)
def test_every_stage_after_lodgement_locks_the_file(client_for, reviewer, stage):
    shipment = _shipment(reviewer, reference=f"SHP-DELETE-{stage}", clearance_stage=stage)
    document = _filed_document(shipment)

    assert client_for.delete(_url(document.pk)).status_code == 409
    assert Document.objects.filter(pk=document.pk).exists()


def test_a_verified_packet_can_still_be_corrected(client_for, reviewer):
    shipment = _shipment(reviewer, clearance_stage=ClearanceStage.VERIFIED)
    document = _filed_document(shipment)

    assert client_for.delete(_url(document.pk)).status_code == 200
    assert not Document.objects.filter(pk=document.pk).exists()


def test_deleting_twice_answers_404_rather_than_500(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment)

    assert client_for.delete(_url(document.pk)).status_code == 200
    assert client_for.delete(_url(document.pk)).status_code == 404


def test_another_clerks_document_is_not_reachable(client_for, reviewer):
    other = get_user_model().objects.create_user(username="someone-else", password="x")
    shipment = _shipment(other, reference="SHP-DELETE-OTHER")
    document = _filed_document(shipment)

    response = client_for.delete(_url(document.pk))

    assert response.status_code == 404
    assert Document.objects.filter(pk=document.pk).exists()
    assert not DocumentDeletion.objects.filter(shipment=shipment).exists()


def test_an_anonymous_caller_cannot_delete(db):
    """The route is closed before the document is even looked up."""
    assert APIClient().delete(_url(9999)).status_code in (401, 403)


def test_a_packet_loses_only_the_document_it_asked_for(client_for, reviewer):
    """The rest of the packet, and its consistency verdicts, survive."""
    shipment = _shipment(reviewer)
    packet = build_bundle(shipment)
    invoice = packet["commercial_invoice"]
    run = invoice.extraction_runs.first()
    DocumentConsistencyCheck.objects.create(
        extraction_run=run,
        check_type=ConsistencyCheckType.ARITHMETIC,
        passed=True,
        message="quantity x unit price matches the total",
    )

    assert client_for.delete(_url(invoice.pk)).status_code == 200

    assert Document.objects.filter(shipment=shipment).count() == len(packet) - 1
    # The verdict described the removed file, so it went with it.
    assert not DocumentConsistencyCheck.objects.filter(extraction_run_id=run.pk).exists()
    assert ExtractionRun.objects.filter(document__shipment=shipment).count() == len(packet) - 1
