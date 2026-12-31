"""Seed and remove the known-good / intentionally mismatched ACD test packets."""

from __future__ import annotations

from pathlib import Path

from django.core.files.uploadedfile import SimpleUploadedFile

from apps.documents.services.upload import save_uploaded_document
from apps.shipments.models import Shipment
from apps.shipments.services.orchestration import run_check_for_shipment

FIXTURE_ROOT = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
GOOD_REFERENCE = "TEST-ACD-GOOD"
MISMATCH_REFERENCE = "TEST-ACD-MISMATCH"
TEST_REFERENCES = (GOOD_REFERENCE, MISMATCH_REFERENCE)

# The four ACD documents named by the fixture workflow. The current ACD v1
# checker also requires a packing list before it will pass a packet, so the
# existing known-good packing-list fixture is filed alongside them.
PACK_FILES: tuple[tuple[str, str], ...] = (
    ("bill_of_lading", "draft_bill_of_lading.pdf"),
    ("commercial_invoice", "commercial_invoice.pdf"),
    ("freight_invoice", "freight_invoice.pdf"),
    ("export_declaration", "export_declaration.pdf"),
)
SUPPORTING_PACKING_LIST = ("packing_list", "packing_list_good.pdf")


def _reference(mismatch: bool) -> str:
    return MISMATCH_REFERENCE if mismatch else GOOD_REFERENCE


def _delete_shipment(shipment: Shipment) -> None:
    for document in list(shipment.documents.all()):
        if document.file:
            try:
                document.file.delete(save=False)
            except OSError:
                pass
    shipment.delete()


def delete_acd_test_shipments() -> list[str]:
    """Remove both ACD test shipments and their stored files."""

    deleted: list[str] = []
    for reference in TEST_REFERENCES:
        for shipment in list(Shipment.objects.filter(reference=reference)):
            _delete_shipment(shipment)
            deleted.append(reference)
    return deleted


def seed_acd_test_shipment(user, *, mismatch: bool = False):
    """Create one ACD fixture shipment, extract its files, and run the check."""

    reference = _reference(mismatch)
    for existing in list(Shipment.objects.filter(reference=reference)):
        _delete_shipment(existing)

    pack_dir = FIXTURE_ROOT / ("acd_mismatch_pack" if mismatch else "acd_test_pack")
    workspace = None
    profile = getattr(user, "profile", None)
    if profile is not None:
        workspace = profile.default_workspace

    shipment = Shipment.objects.create(
        reference=reference,
        importer_name="ACD Test Importer",
        workspace=workspace,
        transport_mode="sea",
        incoterm="FOB",
        port_of_loading="CNSHA",
        port_of_discharge="KEMBA",
        created_by=user,
    )

    files = [(document_type, pack_dir / filename) for document_type, filename in PACK_FILES]
    files.append((SUPPORTING_PACKING_LIST[0], FIXTURE_ROOT / SUPPORTING_PACKING_LIST[1]))
    for document_type, path in files:
        uploaded = SimpleUploadedFile(
            path.name,
            path.read_bytes(),
            content_type="application/pdf",
        )
        save_uploaded_document(
            shipment,
            document_type,
            uploaded,
            uploaded_by=user,
        )

    check_run = run_check_for_shipment(shipment)
    return shipment, check_run


def acd_seed_result(shipment: Shipment, check_run) -> dict:
    """Small JSON-serialisable summary shared by the command and dev endpoint."""

    discrepancies = []
    for field_result in check_run.result.get("field_results", []):
        for failure in field_result.get("failures", []):
            discrepancies.append(
                {
                    "code": failure.get("code"),
                    "field_name": field_result.get("field_name"),
                    "message": failure.get("message"),
                    "documents": failure.get("documents", []),
                    "values": failure.get("values", {}),
                }
            )
    return {
        "id": shipment.pk,
        "reference": shipment.reference,
        "passed": check_run.passed,
        "stale": check_run.stale,
        "missing_documents": check_run.result.get("missing_documents", []),
        "discrepancies": discrepancies,
    }
