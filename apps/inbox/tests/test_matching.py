"""Matching: identifiers become candidates, and drafts never invent a field."""

from __future__ import annotations

from datetime import date

import pytest
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile

from apps.accounts.models import Workspace, WorkspaceMembership
from apps.documents.models import Document, ExtractionRun
from apps.inbox.services.matching import (
    Signals,
    best_match,
    create_draft_shipment,
    draft_fields,
    extract_signals,
    shipments_for_workspace,
    suggest_shipments,
)
from apps.inbox.tests.pdf_builder import build_pdf
from apps.shipments.models import Shipment

BL_TEXT = """\
BILL OF LADING
B/L No: MSCU9048210
Container No: MSKU9048211
Invoice No: INV-2026-0417
Consignee Name: NAIROBI RETAIL LTD
Port of Loading: CNSHA
Port of Discharge: KEMBA
ATA: 12/03/2026
"""


def _workspace(username: str = "inbox-matcher") -> tuple[Workspace, object]:
    user = get_user_model().objects.create_user(username=username, password="x")
    workspace = Workspace.objects.create(name="Coast Customs", created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=user, role=WorkspaceMembership.Role.OWNER
    )
    return workspace, user


def test_signals_read_the_identifiers_a_document_states():
    signals = extract_signals(BL_TEXT)

    assert signals.bill_or_awb == "MSCU9048210"
    assert signals.containers == ("MSKU9048211",)
    assert signals.invoice_numbers == ("INV-2026-0417",)
    assert signals.importer_name == "NAIROBI RETAIL LTD"
    assert signals.port_of_loading == "CNSHA"
    assert signals.port_of_discharge == "KEMBA"
    assert signals.ata_date == "12/03/2026"


def test_signals_leave_absent_identifiers_empty():
    signals = extract_signals("Some trade paperwork")

    assert signals.is_empty
    assert signals.bill_or_awb == ""
    assert signals.importer_name == ""


@pytest.mark.django_db
def test_a_bill_of_lading_number_finds_its_shipment():
    workspace, user = _workspace()
    shipment = Shipment.objects.create(
        reference="SHP-TEST-0001",
        importer_name="Nairobi Retail Ltd",
        bill_or_awb_number="MSCU-9048210",
        workspace=workspace,
        created_by=user,
    )

    candidate = best_match(extract_signals(BL_TEXT), shipments_for_workspace(workspace))

    assert candidate is not None
    assert candidate.shipment.pk == shipment.pk
    assert candidate.confidence >= 0.9
    assert "B/L MSCU9048210 matches" in candidate.label
    assert candidate.basis == "bill_of_lading"


@pytest.mark.django_db
def test_a_container_number_finds_the_shipment_that_already_filed_it():
    workspace, user = _workspace("inbox-container")
    shipment = Shipment.objects.create(
        reference="SHP-TEST-0002",
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
    )
    document = Document.objects.create(
        shipment=shipment,
        document_type="bill_of_lading",
        file=ContentFile(build_pdf(["BILL OF LADING"]), name="bl.pdf"),
        original_filename="bl.pdf",
        file_hash="hash-1",
        uploaded_by=user,
    )
    ExtractionRun.objects.create(
        document=document,
        extractor_used="fallback",
        fields={"container_number": {"value": "MSKU9048211"}},
    )

    candidate = best_match(
        extract_signals("Container No: MSKU9048211"), shipments_for_workspace(workspace)
    )

    assert candidate is not None
    assert candidate.shipment.pk == shipment.pk
    assert candidate.basis == "container"
    assert "Container MSKU9048211 matches" in candidate.reason


@pytest.mark.django_db
def test_an_importer_name_is_only_a_suggestion():
    workspace, user = _workspace("inbox-importer")
    Shipment.objects.create(
        reference="SHP-TEST-0003",
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
    )

    candidate = best_match(
        extract_signals("Consignee Name: NAIROBI RETAIL LTD"),
        shipments_for_workspace(workspace),
    )

    assert candidate is not None
    assert candidate.basis == "importer"
    assert candidate.confidence < 0.8


@pytest.mark.django_db
def test_a_strong_identifier_outranks_a_name_match():
    workspace, user = _workspace("inbox-ranking")
    by_name = Shipment.objects.create(
        reference="SHP-TEST-0004",
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
    )
    by_bill = Shipment.objects.create(
        reference="SHP-TEST-0005",
        importer_name="Other Importer",
        bill_or_awb_number="MSCU9048210",
        workspace=workspace,
        created_by=user,
    )

    ranked = suggest_shipments(extract_signals(BL_TEXT), shipments_for_workspace(workspace))

    assert ranked[0].shipment.pk == by_bill.pk
    assert by_name.pk in [candidate.shipment.pk for candidate in ranked]


@pytest.mark.django_db
def test_no_identifier_means_no_candidate():
    workspace, _user = _workspace("inbox-empty")

    assert best_match(Signals(), shipments_for_workspace(workspace)) is None


def test_draft_fields_carry_only_what_the_document_states():
    fields = draft_fields(extract_signals(BL_TEXT))

    assert fields["importer_name"] == "NAIROBI RETAIL LTD"
    assert fields["bill_or_awb_number"] == "MSCU9048210"
    assert fields["port_of_loading"] == "CNSHA"
    assert fields["port_of_discharge"] == "KEMBA"
    assert fields["ata_date"] == date(2026, 3, 12)


def test_draft_fields_do_not_invent_a_port_or_date():
    fields = draft_fields(extract_signals("Consignee Name: MOMBASA IMPORTS LTD"))

    assert fields == {"importer_name": "MOMBASA IMPORTS LTD"}


@pytest.mark.django_db
def test_a_draft_is_flagged_for_review():
    workspace, user = _workspace("inbox-draft")

    shipment = create_draft_shipment(
        workspace=workspace,
        created_by=user,
        signals=extract_signals(BL_TEXT),
    )

    assert shipment.created_from_inbox is True
    assert shipment.reference.startswith("SHP-")
    assert shipment.port_of_discharge == "KEMBA"


@pytest.mark.django_db
def test_a_draft_without_an_importer_says_so_instead_of_guessing():
    workspace, user = _workspace("inbox-noname")

    shipment = create_draft_shipment(workspace=workspace, created_by=user, signals=Signals())

    assert "confirm" in shipment.importer_name.lower()
