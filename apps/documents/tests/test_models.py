"""Persistence tests for shipment-document extraction and review audit data."""

from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model

from apps.documents.models import (
    Document,
    DocumentFieldVerification,
    DocumentType,
    ExtractionRun,
    VerificationStatus,
)
from apps.documents.serializers import DocumentSerializer
from apps.shipments.models import Shipment


@pytest.mark.django_db
def test_document_exposes_unconfirmed_fields_and_user_review_history():
    user = get_user_model().objects.create_user(username="document-reviewer")
    shipment = Shipment.objects.create(
        reference="SHP-DOCUMENT-001",
        importer_name="Nairobi Retail",
        created_by=user,
    )
    document = Document.objects.create(
        shipment=shipment,
        document_type=DocumentType.COMMERCIAL_INVOICE,
        file="documents/invoice.pdf",
        original_filename="invoice.pdf",
        file_hash="a" * 64,
        uploaded_by=user,
    )
    ExtractionRun.objects.create(
        document=document,
        extractor_used="llm",
        fields={
            "invoice_number": {
                "value": "INV-001",
                "confidence": 0.98,
                "source_snippet": "Invoice No: INV-001",
                "page_number": 1,
            },
        },
    )
    DocumentFieldVerification.objects.create(
        document=document,
        field_name="invoice_number",
        status=VerificationStatus.OVERRIDDEN,
        extracted_value="INV-001",
        verified_value="INV-001A",
        source_page_number=1,
        source_snippet="Invoice No: INV-001",
        bounding_box={"x0": "10", "y0": "20", "x1": "100", "y1": "40"},
        confidence_score=Decimal("0.98000"),
        actor=user,
        reason="Corrected against the signed invoice.",
    )

    data = DocumentSerializer(document).data

    assert data["uploaded_by"] == user.pk
    assert data["verification_status"] == {"invoice_number": "overridden"}
    event = data["field_verifications"][0]
    assert event["actor"] == user.pk
    assert event["actor_username"] == "document-reviewer"
    assert event["reason"] == "Corrected against the signed invoice."


@pytest.mark.django_db
def test_document_types_include_required_trade_paperwork():
    values = {value for value, _label in DocumentType.choices}

    assert {
        "commercial_invoice",
        "packing_list",
        "bill_of_lading",
        "airway_bill",
        "certificate_of_origin",
        "insurance_certificate",
        "idf_permit",
    } <= values
