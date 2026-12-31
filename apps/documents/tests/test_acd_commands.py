"""ACD fixture seeding and orphan-media cleanup commands."""

from __future__ import annotations

from io import StringIO
from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.management import call_command
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from apps.documents.models import Document
from apps.shipments.models import Shipment

GOOD_REFERENCE = "TEST-ACD-GOOD"
MISMATCH_REFERENCE = "TEST-ACD-MISMATCH"


@pytest.fixture
def seed_user(db):
    return get_user_model().objects.create_user(
        username="acd-seeder",
        email="seed@example.test",
        password="test-password",
        is_superuser=True,
        is_staff=True,
    )


def _run_seed(*args):
    out = StringIO()
    call_command("seed_acd_test_shipment", *args, stdout=out)
    return out.getvalue()


def _discrepancies(check_run):
    return [
        failure
        for field_result in check_run.result.get("field_results", [])
        for failure in field_result.get("failures", [])
    ]


def test_seed_good_shipment_passes_with_zero_discrepancies(seed_user):
    _run_seed()

    shipment = Shipment.objects.get(reference=GOOD_REFERENCE)
    assert shipment.created_by == seed_user
    assert {document.document_type for document in shipment.documents.all()} >= {
        "bill_of_lading",
        "commercial_invoice",
        "export_declaration",
        "freight_invoice",
        "packing_list",
    }

    check_run = shipment.check_runs.get()
    assert check_run.passed is True
    assert check_run.result["missing_documents"] == []
    assert _discrepancies(check_run) == []


def test_seed_mismatch_shipment_flags_weight_and_hs_length(seed_user):
    _run_seed("--mismatch")

    shipment = Shipment.objects.get(reference=MISMATCH_REFERENCE)
    check_run = shipment.check_runs.get()
    failures = _discrepancies(check_run)
    messages = " ".join(failure["message"] for failure in failures)

    assert check_run.passed is False
    assert any(failure["code"] == "mismatch" for failure in failures)
    assert "1300.00 (1300 KG)" in messages
    assert "1200.00 (1200 KG)" in messages
    assert "847150000" in messages
    assert any(
        "commercial_invoice=8471500000" in failure["message"]
        and "export_declaration=847150000" in failure["message"]
        for failure in failures
    )


def test_seed_delete_removes_shipments_and_files(seed_user, settings, tmp_path):
    _run_seed()
    shipment = Shipment.objects.get(reference=GOOD_REFERENCE)
    stored_names = list(shipment.documents.values_list("file", flat=True))
    assert stored_names
    storage = shipment.documents.first().file.storage
    assert all(storage.exists(name) for name in stored_names)

    _run_seed("--delete")

    assert not Shipment.objects.filter(reference__in=[GOOD_REFERENCE, MISMATCH_REFERENCE]).exists()
    assert all(not storage.exists(name) for name in stored_names)


def test_dev_seed_endpoint_is_404_outside_debug(seed_user):
    client = APIClient()
    client.force_authenticate(user=seed_user)

    with override_settings(DEBUG=False):
        response = client.post(reverse("dev-seed-acd"), {"mode": "good"}, format="json")

    assert response.status_code == 404
    assert not Shipment.objects.filter(reference=GOOD_REFERENCE).exists()


def test_dev_seed_endpoint_seeds_and_deletes_in_debug(seed_user):
    client = APIClient()
    client.force_authenticate(user=seed_user)

    with override_settings(DEBUG=True):
        created = client.post(reverse("dev-seed-acd"), {"mode": "good"}, format="json")
        assert created.status_code == 201
        assert created.json()["reference"] == GOOD_REFERENCE
        assert created.json()["passed"] is True

        invalid = client.post(reverse("dev-seed-acd"), {"mode": "broken"}, format="json")
        assert invalid.status_code == 400

        deleted = client.post(reverse("dev-seed-acd"), {"delete": True}, format="json")
        assert deleted.status_code == 200
        assert deleted.json()["deleted"] == [GOOD_REFERENCE]

    assert not Shipment.objects.filter(reference=GOOD_REFERENCE).exists()


def test_cleanup_orphan_media_dry_run_then_real_run(seed_user, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = Shipment.objects.create(
        reference="SHP-CLEANUP-001",
        importer_name="Cleanup importer",
        created_by=seed_user,
    )
    document = Document.objects.create(
        shipment=shipment,
        document_type="commercial_invoice",
        file=ContentFile(b"%PDF-1.4 kept", name="documents/2026/01/kept.pdf"),
        original_filename="kept.pdf",
        file_hash="b" * 64,
        uploaded_by=seed_user,
    )
    orphan = Path(tmp_path) / "documents" / "2026" / "01" / "orphan.pdf"
    nested_orphan = Path(tmp_path) / "documents" / "2026" / "02" / "nested.pdf"
    orphan.parent.mkdir(parents=True, exist_ok=True)
    nested_orphan.parent.mkdir(parents=True, exist_ok=True)
    orphan.write_bytes(b"%PDF-1.4 orphan")
    nested_orphan.write_bytes(b"%PDF-1.4 nested orphan")
    kept_path = Path(tmp_path) / document.file.name

    dry_run_out = StringIO()
    call_command("cleanup_orphan_media", "--dry-run", stdout=dry_run_out)
    assert "Would delete 2 orphaned file(s)." in dry_run_out.getvalue()
    assert orphan.exists()
    assert nested_orphan.exists()

    real_out = StringIO()
    call_command("cleanup_orphan_media", stdout=real_out)
    assert "Deleted 2 orphaned file(s)." in real_out.getvalue()
    assert not orphan.exists()
    assert not nested_orphan.exists()
    assert kept_path.exists()
