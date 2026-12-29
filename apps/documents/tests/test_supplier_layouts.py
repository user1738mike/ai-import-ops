"""Supplier layout library: fingerprinting, learning, matching and the API.

The learning story is exercised end to end through the real upload path:
five invoices from one supplier teach the layout, the sixth is extracted
with the layout stamped on its run, and with a provider stub that only
answers the layout-specific prompt, the fallback rate for that supplier
drops to zero while an unknown supplier still falls back.
"""

import json
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import Workspace, WorkspaceMembership
from apps.documents.extractors.layout import (
    fingerprint_hash,
    layout_fingerprint,
    layout_similarity,
    supplier_name_for,
)
from apps.documents.extractors.llm_extractor import (
    FORBIDDEN_PROMPT_TERMS,
    LlmExtractor,
    build_layout_prompt,
)
from apps.documents.models import SupplierLayout
from apps.documents.services.upload import save_uploaded_document
from apps.shipments.models import Shipment


def _pdf_bytes(page_texts: list[list[str]]) -> bytes:
    """Build a minimal valid single-font PDF whose pages carry plain text."""

    def escape(value: str) -> str:
        return value.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")

    objects: list[bytes] = []
    n_pages = len(page_texts)
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{5 + 2 * i} 0 R" for i in range(n_pages))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {n_pages} >>".encode())
    objects.append(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica " b"/Encoding /WinAnsiEncoding >>"
    )
    for i, lines in enumerate(page_texts):
        stream = (
            "BT /F1 10 Tf 40 700 Td 14 TL\n"
            + "".join(f"({escape(line)}) Tj T*\n" for line in lines)
            + "ET"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream".encode())
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> "
                f"/MediaBox [0 0 612 792] /Contents {4 + 2 * i} 0 R >>"
            ).encode()
        )
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n" f"{xref_at}\n%%EOF\n"
    ).encode()
    return bytes(out)


def _invoice_pdf(supplier: str, serial: int, extra_heading: str | None = None) -> bytes:
    lines = [
        supplier,
        "Commercial Invoice",
        f"Invoice Number: INV-2026-{serial:03d}",
        f"Shipper: {supplier}",
        "Consignee: Nairobi Retail Ltd",
        "HS Code: 8471500000",
        "Product: Laptops",
        "Quantity: 10",
        "Unit Price: 25.00",
        "Currency: USD",
        "Weight: 100 KG",
        "Freight: 5.00",
        "Total: 255.00 USD",
    ]
    if extra_heading:
        lines.append(extra_heading)
    return _pdf_bytes([lines])


@pytest.fixture(autouse=True)
def _deterministic(settings, tmp_path):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""
    settings.MEDIA_ROOT = tmp_path


@pytest.fixture
def agency(db):
    user = get_user_model().objects.create_user(
        username="layout-clerk", password="Onboarding-Strong-Password-748!"
    )
    workspace = Workspace.objects.create(name="Coast Customs", created_by=user)
    WorkspaceMembership.objects.create(workspace=workspace, user=user, role="owner")
    return user, workspace


def _upload(workspace, user, serial: int, supplier="Shenzhen Exports Ltd", **kwargs):
    shipment = Shipment.objects.create(
        reference=f"SHP-LAYOUT-{serial:03d}",
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
    )
    upload = SimpleUploadedFile(
        f"invoice-{serial}.pdf",
        _invoice_pdf(supplier, serial, **kwargs),
        content_type="application/pdf",
    )
    return save_uploaded_document(shipment, "commercial_invoice", upload, uploaded_by=user)


def _complete_llm_payload() -> str:
    fields = {
        "hs_code": "8471500000",
        "product_name": "Laptops",
        "quantity": "10",
        "unit_price": "25.00",
        "value": "250.00",
        "currency": "USD",
        "shipper_name": "Shenzhen Exports Ltd",
        "consignee_name": "Nairobi Retail Ltd",
        "weight": "100",
        "weight_unit": "KG",
        "freight_amount": "5.00",
    }
    return json.dumps(
        {
            name: {
                "value": value,
                "confidence": 0.99,
                "source_snippet": f"{name}: {value}",
                "page_number": 1,
            }
            for name, value in fields.items()
        }
    )


# --------------------------------------------------------------------------
# Fingerprint primitives


def test_fingerprint_ignores_values_but_keeps_headings_and_letterhead():
    first = layout_fingerprint(
        ["Shenzhen Exports Ltd\nInvoice Number: INV-1\nShipper: Shenzhen Exports Ltd"]
    )
    second = layout_fingerprint(
        ["Shenzhen Exports Ltd\nInvoice Number: INV-2\nShipper: Shenzhen Exports Ltd"]
    )

    assert first == second
    assert layout_similarity(first, second) == Decimal("1.0000")
    assert fingerprint_hash(first) == fingerprint_hash(second)
    assert "invoice number" in first["anchors"]
    assert "header:shenzhen" in first["anchors"]


def test_supplier_name_resolution():
    assert supplier_name_for("commercial_invoice", {"shipper_name": " Acme Ltd "}) == "Acme Ltd"
    assert supplier_name_for("commercial_invoice", {"shipper_name": ""}) is None
    assert supplier_name_for("packing_list", {"quantity": "10"}) is None


def test_layout_prompt_carries_headings_without_comparison_vocabulary():
    prompt = build_layout_prompt(
        "commercial_invoice",
        {
            "supplier_name": "Shenzhen Exports Ltd",
            "anchors": ["invoice number", "shipper", "header:shenzhen"],
        },
    )

    assert "Shenzhen Exports Ltd" in prompt
    assert "invoice number" in prompt
    assert "header:shenzhen" not in prompt
    for term in FORBIDDEN_PROMPT_TERMS:
        assert term not in prompt.lower()


# --------------------------------------------------------------------------
# Learning through the upload path


@pytest.mark.django_db
def test_layout_is_learned_after_five_shipments_and_used_on_the_sixth(agency):
    user, workspace = agency
    documents = [_upload(workspace, user, serial) for serial in range(1, 7)]

    layout = SupplierLayout.objects.get(workspace=workspace, supplier_key="shenzhen exports ltd")
    assert layout.document_type == "commercial_invoice"
    assert layout.sample_count == 6
    assert layout.confidence == Decimal("1.0000")

    # Below five samples the row only records learning; the sixth document
    # is the first extracted *with* the layout.
    for document in documents[:5]:
        run = document.extraction_runs.first()
        assert run.supplier_layout_id is None
    sixth = documents[5].extraction_runs.first()
    assert sixth.supplier_layout_id == layout.pk
    assert sixth.layout_similarity == Decimal("1.0000")


@pytest.mark.django_db
def test_a_different_template_from_another_supplier_learns_separately(agency):
    user, workspace = agency
    _upload(workspace, user, 1)
    _upload(
        workspace,
        user,
        2,
        supplier="Guangzhou Bright Trading",
        extra_heading="Payment Terms: Telegraphic Transfer",
    )

    layouts = SupplierLayout.objects.filter(workspace=workspace)
    assert layouts.count() == 2
    assert set(layouts.values_list("supplier_key", flat=True)) == {
        "shenzhen exports ltd",
        "guangzhou bright trading",
    }


@pytest.mark.django_db
def test_layout_prompt_drops_the_fallback_rate_for_the_learned_supplier(
    agency, monkeypatch, settings
):
    user, workspace = agency
    for serial in range(1, 6):
        _upload(workspace, user, serial)

    seen_prompts: list[str] = []

    def transport(text: str) -> str:
        seen_prompts.append(text)
        # The stub only answers competently when the supplier's headings are
        # handed over with the prompt — the generic prompt gets garbage.
        if "Known layout:" in text:
            return _complete_llm_payload()
        return "not json at all"

    def llm_factory(api_key=None, model=None, fallback=None, **kwargs):
        return LlmExtractor(
            api_key=api_key,
            model=model,
            transport=transport,
            fallback=fallback,
            layout_hints=kwargs.get("layout_hints"),
        )

    monkeypatch.setattr("apps.documents.services.pipeline.LlmExtractor", llm_factory)
    settings.AI_API_KEY = "test-key"
    settings.AI_MODEL = "test-model"

    learned = _upload(workspace, user, 6)
    learned_run = learned.extraction_runs.first()
    assert learned_run.supplier_layout_id is not None
    assert learned_run.extractor_used == "llm"
    assert not any("fallback used" in error for error in learned_run.errors)
    assert "Known layout:" in seen_prompts[-1]

    unknown = _upload(
        workspace,
        user,
        7,
        supplier="Mombasa Marine Supplies",
        extra_heading="Payment Terms: Telegraphic Transfer",
    )
    unknown_run = unknown.extraction_runs.first()
    assert unknown_run.supplier_layout_id is None
    assert unknown_run.extractor_used == "fallback"
    assert any("fallback used" in error for error in unknown_run.errors)


# --------------------------------------------------------------------------
# Settings API


@pytest.fixture
def api_client(agency):
    user, _workspace = agency
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.mark.django_db
def test_layouts_api_list_delete_relearn_and_mark(agency, api_client):
    user, workspace = agency
    [_upload(workspace, user, serial) for serial in range(1, 4)]

    response = api_client.get(reverse("supplier-layout-list"))
    assert response.status_code == 200, response.data
    assert len(response.data) == 1
    row = response.data[0]
    assert row["supplier_name"] == "Shenzhen Exports Ltd"
    assert row["document_type_label"] == "Commercial invoice"
    assert row["sample_count"] == 3
    assert row["confidence"] == "1.0000"
    layout_id = row["id"]

    # Relearn recomputes confidence and count from the filed documents,
    # undoing any drift in the stored row.
    layout = SupplierLayout.objects.get(pk=layout_id)
    layout.confidence = Decimal("0.1000")
    layout.sample_count = 99
    layout.save(update_fields=["confidence", "sample_count"])
    response = api_client.post(reverse("supplier-layout-relearn", args=[layout_id]))
    assert response.status_code == 200, response.data
    assert response.data["confidence"] == "1.0000"
    assert response.data["sample_count"] == 3

    # Marking an already-stamped document's sibling stamps the run and
    # counts the document; marking again returns the same layout.
    fresh = _upload(workspace, user, 4)
    response = api_client.post(
        reverse("supplier-layout-from-document"),
        {"document_id": fresh.pk},
        format="json",
    )
    assert response.status_code == 201, response.data
    assert response.data["id"] == layout_id
    run = fresh.extraction_runs.first()
    assert run.supplier_layout_id == layout_id

    # The Verify payload carries the badge data and the unsure signal.
    shipment_response = api_client.get(f"/api/shipments/{fresh.shipment_id}/")
    document_row = next(
        item for item in shipment_response.data["documents"] if item["id"] == fresh.pk
    )
    extraction = document_row["latest_extraction"]
    assert extraction["supplier_layout"]["supplier_name"] == "Shenzhen Exports Ltd"
    # Three uploads plus this document's own upload counted it; marking an
    # existing layout stamps the run without counting the document twice.
    assert extraction["supplier_layout"]["sample_count"] == 4
    assert extraction["needs_review"] is True

    assert api_client.delete(reverse("supplier-layout-delete", args=[layout_id])).status_code == 204
    assert not SupplierLayout.objects.filter(pk=layout_id).exists()
    # Runs survive a layout deletion; their FK simply unsets.
    run.refresh_from_db()
    assert run.supplier_layout_id is None


@pytest.mark.django_db
def test_layouts_api_is_workspace_scoped(agency, api_client):
    user, workspace = agency
    _upload(workspace, user, 1)
    layout = SupplierLayout.objects.get(workspace=workspace)

    other_user = get_user_model().objects.create_user(
        username="other-clerk", password="Onboarding-Strong-Password-748!"
    )
    other_workspace = Workspace.objects.create(name="Other Agency", created_by=other_user)
    WorkspaceMembership.objects.create(workspace=other_workspace, user=other_user, role="owner")
    other_client = APIClient()
    other_client.force_authenticate(user=other_user)

    assert other_client.get(reverse("supplier-layout-list")).data == []
    delete_response = other_client.delete(reverse("supplier-layout-delete", args=[layout.pk]))
    assert delete_response.status_code == 404
    assert (
        other_client.post(reverse("supplier-layout-relearn", args=[layout.pk])).status_code == 404
    )
    assert SupplierLayout.objects.filter(pk=layout.pk).exists()
