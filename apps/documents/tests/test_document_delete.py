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
from apps.shipments.models import CheckRun, ClearanceStage, Shipment
from apps.shipments.services.orchestration import run_check_for_shipment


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

    assert response.status_code == 204
    assert not Document.objects.filter(pk=document.pk).exists()
    # Nothing describes a file that no longer exists.
    assert not ExtractionRun.objects.filter(document_id=document.pk).exists()
    assert not DocumentFieldVerification.objects.filter(document_id=document.pk).exists()
    assert not storage.exists(stored_name)


def test_the_deletion_carries_the_identity_of_what_was_removed(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment, filename="wrong-invoice.pdf")

    response = client_for.delete(_url(document.pk))

    assert response.status_code == 204
    assert getattr(response, "content", b"") == b""
    record = DocumentDeletion.objects.get(shipment=shipment)
    assert record.document_id == document.pk
    assert record.document_type == "commercial_invoice"
    assert record.original_filename == "wrong-invoice.pdf"
    assert record.file_hash == "a" * 64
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


def test_the_shipment_list_no_longer_includes_a_deleted_document(client_for, reviewer):
    shipment = _shipment(reviewer, reference="SHP-DELETE-LIST")
    invoice = _filed_document(shipment)
    packing = _filed_document(
        shipment, document_type="packing_list", filename="packing.pdf"
    )

    before = client_for.get(reverse("shipment-list")).json()
    row_before = next(row for row in before["results"] if row["id"] == shipment.pk)
    assert {item["id"] for item in row_before["documents"]} == {invoice.pk, packing.pk}

    assert client_for.delete(_url(invoice.pk)).status_code == 204

    after_response = client_for.get(reverse("shipment-list"))
    assert after_response.headers.get("Cache-Control") == "no-store"
    after = after_response.json()
    row_after = next(row for row in after["results"] if row["id"] == shipment.pk)
    assert [item["id"] for item in row_after["documents"]] == [packing.pk]
    assert list(
        Shipment.objects.get(pk=shipment.pk).documents.values_list("id", flat=True)
    ) == [packing.pk]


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
    assert document.file.storage.exists(document.file.name)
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

    assert client_for.delete(_url(document.pk)).status_code == 204
    assert not Document.objects.filter(pk=document.pk).exists()


def test_deleting_twice_answers_404_rather_than_500(client_for, reviewer):
    shipment = _shipment(reviewer)
    document = _filed_document(shipment)

    assert client_for.delete(_url(document.pk)).status_code == 204
    assert client_for.delete(_url(document.pk)).status_code == 404


def test_a_non_owner_member_gets_403_and_the_file_survives(client_for, reviewer):
    from apps.accounts.models import Workspace, WorkspaceMembership

    owner = get_user_model().objects.create_user(username="shipment-owner", password="x")
    workspace = Workspace.objects.create(name="Forbidden agency", created_by=owner)
    WorkspaceMembership.objects.create(
        workspace=workspace,
        user=reviewer,
        role=WorkspaceMembership.Role.MEMBER,
    )
    shipment = _shipment(owner, reference="SHP-DELETE-FORBIDDEN", workspace=workspace)
    document = _filed_document(shipment)
    storage, stored_name = document.file.storage, document.file.name

    response = client_for.delete(_url(document.pk))

    assert response.status_code == 403
    assert storage.exists(stored_name)
    assert Document.objects.filter(pk=document.pk).exists()
    assert not DocumentDeletion.objects.filter(shipment=shipment).exists()


def test_a_workspace_admin_can_delete_another_clerks_document(reviewer):
    from apps.accounts.models import Workspace, WorkspaceMembership

    workspace = Workspace.objects.create(name="Delete agency", created_by=reviewer)
    admin = get_user_model().objects.create_user(username="agency-admin", password="x")
    WorkspaceMembership.objects.create(
        workspace=workspace,
        user=admin,
        role=WorkspaceMembership.Role.ADMIN,
    )
    shipment = _shipment(reviewer, reference="SHP-DELETE-ADMIN", workspace=workspace)
    document = _filed_document(shipment)
    client = APIClient()
    client.force_authenticate(user=admin)

    assert client.delete(_url(document.pk)).status_code == 204
    assert not Document.objects.filter(pk=document.pk).exists()


def test_an_anonymous_caller_cannot_delete(db):
    """The route is closed before the document is even looked up."""
    assert APIClient().delete(_url(9999)).status_code in (401, 403)


def test_a_dependent_check_run_is_preserved_but_marked_stale(client_for, reviewer):
    shipment = _shipment(reviewer, reference="SHP-DELETE-STALE")
    packet = build_bundle(shipment)
    check_run = run_check_for_shipment(shipment)
    invoice = packet["commercial_invoice"]

    assert client_for.delete(_url(invoice.pk)).status_code == 204

    check_run.refresh_from_db()
    assert check_run.stale is True
    assert CheckRun.objects.filter(shipment=shipment, pk=check_run.pk).exists()
    assert not check_run.documents.filter(pk=invoice.pk).exists()


def test_the_next_check_reports_the_deleted_type_missing(client_for, reviewer):
    shipment = _shipment(reviewer, reference="SHP-DELETE-MISSING")
    packet = build_bundle(shipment)
    run_check_for_shipment(shipment)

    assert client_for.delete(_url(packet["commercial_invoice"].pk)).status_code == 204

    next_run = run_check_for_shipment(shipment)
    assert next_run.stale is False
    assert "commercial_invoice" in next_run.result["missing_documents"]
    assert any(failure["code"] == "missing_document" for failure in next_run.result["failures"])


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

    assert client_for.delete(_url(invoice.pk)).status_code == 204

    assert Document.objects.filter(shipment=shipment).count() == len(packet) - 1
    # The verdict described the removed file, so it went with it.
    assert not DocumentConsistencyCheck.objects.filter(extraction_run_id=run.pk).exists()
    assert ExtractionRun.objects.filter(document__shipment=shipment).count() == len(packet) - 1
