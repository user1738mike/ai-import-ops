"""The client portal: a token that shows one shipment and nothing else.

Two audiences are tested here. The importer holds only a URL, so every request
below is made without credentials; the agent's side is tested for what the
header needs (an active link or none), for rotation killing the old URL, and for
the badge that tells a clerk the client has done something.
"""

from __future__ import annotations

import json
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.services import create_workspace_for_user
from apps.compliance.rules.registry import current_version
from apps.documents.models import Document
from apps.documents.tests.support import build_bundle
from apps.landed_cost.models import ClearingChargeLine, LandedCostValuation
from apps.portal.models import AgentNotification, ClientPortalLink, PortalQuestion
from apps.shipments.models import CheckRun, ClearanceEvent, Shipment
from apps.shipments.services.orchestration import run_check_for_shipment

FIXTURE_DIR = Path(__file__).resolve().parents[2] / "documents" / "tests" / "fixtures"


@pytest.fixture(autouse=True)
def no_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


@pytest.fixture
def agency(db):
    """One clerk in one workspace: the agency that owns the shipment."""
    user = get_user_model().objects.create_user(
        username="portal-clerk",
        password="test-password",
        email="clerk@agency.co.ke",
    )
    workspace = create_workspace_for_user(user, "Coast Customs")
    return user, workspace


@pytest.fixture
def agent(agency):
    user, _workspace = agency
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.fixture
def importer():
    """The client: no account, no session, just the link."""
    return APIClient()


def _shipment(agency, reference="SHP-PORTAL-001", **kwargs):
    user, workspace = agency
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
        **kwargs,
    )


def _link_for(shipment, user=None) -> ClientPortalLink:
    return ClientPortalLink.objects.create(shipment=shipment, created_by=user)


def _checked_shipment(agency, *, omissions: tuple[str, ...] = ()):
    """A shipment with a real ACD packet and a real check run."""
    shipment = _shipment(agency)
    overrides = {document_type: None for document_type in omissions}
    build_bundle(shipment, overrides)
    run_check_for_shipment(shipment)
    return shipment


def _pdf(name="client-invoice.pdf") -> SimpleUploadedFile:
    return SimpleUploadedFile(
        name,
        (FIXTURE_DIR / "commercial_invoice_good.pdf").read_bytes(),
        content_type="application/pdf",
    )


# --------------------------------------------------------------------- sharing


def test_sharing_needs_a_signed_in_agent(db, importer):
    shipment = Shipment.objects.create(
        reference="SHP-PORTAL-ANON",
        importer_name="Nairobi Retail Ltd",
        created_by=get_user_model().objects.create_user(username="owner-anon"),
    )

    response = importer.post(reverse("shipment-client-link", args=[shipment.pk]))

    assert response.status_code in (401, 403)


def test_the_agent_shares_a_link_and_the_shipment_payload_carries_it(agency, agent):
    shipment = _shipment(agency)
    user, _workspace = agency

    created = agent.post(reverse("shipment-client-link", args=[shipment.pk]))

    assert created.status_code == 201, created.data
    assert created.data["rotated"] is False
    assert created.data["is_active"] is True
    assert created.data["portal_path"] == f"/portal/{created.data['token']}"

    payload = agent.get(reverse("shipment-detail", args=[shipment.pk])).data
    assert payload["client_link"]["token"] == created.data["token"]
    link = ClientPortalLink.objects.get(shipment=shipment)
    assert link.created_by == user


def test_a_shipment_that_was_never_shared_says_so(agency, agent):
    shipment = _shipment(agency)

    payload = agent.get(reverse("shipment-detail", args=[shipment.pk])).data

    assert payload["client_link"] is None


def test_rotating_replaces_the_link_and_retires_the_old_url(agency, agent, importer):
    shipment = _shipment(agency)
    first = agent.post(reverse("shipment-client-link", args=[shipment.pk])).data

    second = agent.post(reverse("shipment-client-link", args=[shipment.pk]))

    assert second.status_code == 201
    assert second.data["rotated"] is True
    assert second.data["token"] != first["token"]

    assert importer.get(reverse("portal-detail", args=[first["token"]])).status_code == 410
    assert importer.get(reverse("portal-detail", args=[second.data["token"]])).status_code == 200
    assert ClientPortalLink.objects.filter(shipment=shipment).count() == 2


def test_revoking_kills_the_url_and_keeps_the_record(agency, agent, importer):
    shipment = _shipment(agency)
    token = agent.post(reverse("shipment-client-link", args=[shipment.pk])).data["token"]

    revoked = agent.delete(reverse("shipment-client-link", args=[shipment.pk]))

    assert revoked.status_code == 200
    assert revoked.data["is_active"] is False
    assert revoked.data["revoked_at"] is not None
    assert importer.get(reverse("portal-detail", args=[token])).status_code == 410
    # History is kept: the link existed and was withdrawn.
    assert ClientPortalLink.objects.filter(shipment=shipment, token=token).exists()


def test_revoking_what_was_never_shared_is_a_404(agency, agent):
    shipment = _shipment(agency)

    response = agent.delete(reverse("shipment-client-link", args=[shipment.pk]))

    assert response.status_code == 404
    assert "no active client link" in response.data["detail"].lower()


def test_another_agency_cannot_share_or_revoke_this_link(db, agency, importer):
    shipment = _shipment(agency)
    outsider = get_user_model().objects.create_user(username="other-agency-clerk")
    create_workspace_for_user(outsider, "Mombasa Brokers")
    rival = APIClient()
    rival.force_authenticate(user=outsider)

    assert rival.post(reverse("shipment-client-link", args=[shipment.pk])).status_code == 404
    assert rival.delete(reverse("shipment-client-link", args=[shipment.pk])).status_code == 404
    assert ClientPortalLink.objects.filter(shipment=shipment).count() == 0


# ------------------------------------------------------------------- the payload


def test_the_portal_payload_carries_only_client_safe_fields(agency, importer):
    shipment = _checked_shipment(agency)
    token = _link_for(shipment).token

    response = importer.get(reverse("portal-detail", args=[token]))

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {
        "agency",
        "shipment",
        "stage",
        "blockers",
        "missing_documents",
        "received_documents",
        "upload_options",
        "landed_cost",
        "audit_trail",
        "questions",
        "shared_at",
    }
    serialized = json.dumps(body)
    # Nobody's identity, reasoning, or engine internals travel to a client.
    for forbidden in (
        "portal-clerk",
        "clerk@agency.co.ke",
        "resolved_by",
        "resolution",
        "reason",
        "duty_rate",
        "exchange_rate",
        "idf_floor",
        "extractor_used",
        "file_hash",
        "uploaded_by",
        "workspace",
        "actor",
        "note",
    ):
        assert forbidden not in serialized, forbidden


def test_the_portal_says_what_is_blocking_clearance_in_plain_english(agency, importer):
    shipment = _checked_shipment(agency, omissions=("export_declaration",))
    token = _link_for(shipment).token

    body = importer.get(reverse("portal-detail", args=[token])).json()

    sentences = [blocker["sentence"] for blocker in body["blockers"]]
    assert any("export declaration" in sentence.lower() for sentence in sentences)
    assert [item["label"] for item in body["missing_documents"]] == ["Export declaration"]
    assert body["stage"]["label"] == "Packet received"
    assert [step["value"] for step in body["stage"]["steps"]][0] == "packet_received"
    assert len(body["stage"]["steps"]) == 6
    assert body["stage"]["steps"][0]["state"] == "current"
    # The CTA offers the missing type first.
    assert body["upload_options"][0]["document_type"] == "export_declaration"


def test_disagreements_are_one_grouped_sentence_not_one_per_finding(agency, importer):
    """Several rules can flag the same field; a client reads it once."""
    shipment = _shipment(agency)
    build_bundle(
        shipment,
        {
            "commercial_invoice": {"value": "100.00"},
            "export_declaration": {"value": "101.00"},
        },
    )
    run_check_for_shipment(shipment)
    token = _link_for(shipment).token

    body = importer.get(reverse("portal-detail", args=[token])).json()

    disagreements = [item for item in body["blockers"] if item["code"] == "documents_disagree"]
    assert len(disagreements) == 1
    assert disagreements[0]["sentence"].count("value") == 1
    assert "your agent is confirming which one is right" in disagreements[0]["sentence"].lower()


def test_a_clean_shipment_has_nothing_blocking(agency, importer):
    shipment = _checked_shipment(agency)
    token = _link_for(shipment).token

    body = importer.get(reverse("portal-detail", args=[token])).json()

    assert [blocker["code"] for blocker in body["blockers"]] == []
    assert all(step["state"] != "upcoming" for step in body["stage"]["steps"][:1])


def test_the_read_stamps_last_viewed_at_once_a_minute(agency, importer):
    shipment = _shipment(agency)
    link = _link_for(shipment)
    stale = timezone.now() - timedelta(minutes=5)
    link.last_viewed_at = stale
    link.save(update_fields=["last_viewed_at"])

    importer.get(reverse("portal-detail", args=[link.token]))
    link.refresh_from_db()
    first_view = link.last_viewed_at
    assert first_view > stale

    importer.get(reverse("portal-detail", args=[link.token]))
    link.refresh_from_db()
    assert link.last_viewed_at == first_view


def test_the_landed_cost_breakdown_matches_the_agent_numbers(agency, importer):
    shipment = _shipment(agency)
    user, workspace = agency
    valuation = LandedCostValuation.objects.create(
        shipment=shipment,
        workspace=workspace,
        currency="USD",
        incoterm="CIF",
        freight=Decimal("250.00"),
        insurance=Decimal("0.00"),
        exchange_rate=Decimal("129.5000"),
        rate_source="internal-bank-feed",
        totals={
            "fob": "100.00",
            "freight": "250.00",
            "insurance": "0.00",
            "cif": "350.00",
            "import_duty": "87.50",
            "excise": "0.00",
            "idf": "1.23",
            "rdl": "5.25",
            "vat": "75.34",
            "clearing_total": "12000.00",
            "total": "12160.00",
            "per_unit": "1216.00",
            "idf_floor_applied": True,
            "warnings": ["internal note"],
            "lines": [],
        },
        calculated_at=timezone.now(),
        created_by=user,
    )
    ClearingChargeLine.objects.create(
        valuation=valuation,
        description="Clearing agent fee",
        currency="KES",
        amount=Decimal("12000.00"),
    )
    token = _link_for(shipment).token

    body = importer.get(reverse("portal-detail", args=[token])).json()

    cost = body["landed_cost"]
    assert cost["available"] is True
    assert cost["currency"] == "USD"
    figures = {figure["key"]: figure["amount"] for figure in cost["figures"]}
    assert figures["fob"] == "100.00"
    assert figures["total"] == "12160.00"
    assert cost["charges"] == [
        {"description": "Clearing agent fee", "currency": "KES", "amount": "12000.00"}
    ]
    serialized = json.dumps(cost)
    assert "129.5" not in serialized
    assert "internal-bank-feed" not in serialized
    assert "idf_floor" not in serialized


def test_the_audit_trail_is_simplified_and_anonymous(agency, importer):
    shipment = _shipment(agency)
    user, _workspace = agency
    ClearanceEvent.objects.create(
        shipment=shipment,
        stage="verified",
        actor=user,
        note="clerk: waived dutiable value, see override 42",
    )
    token = _link_for(shipment).token

    body = importer.get(reverse("portal-detail", args=[token])).json()

    trail = body["audit_trail"]
    # Creating the shipment records "packet received"; the verified stage is the
    # one carrying the clerk's internal note.
    assert [item["stage"] for item in trail] == ["packet_received", "verified"]
    assert trail[1]["sentence"] == "Your documents were checked against each other and verified."
    serialized = json.dumps(trail)
    assert "override 42" not in serialized
    assert "portal-clerk" not in serialized


def test_an_unknown_token_is_a_404_and_a_withdrawn_one_explains_itself(agency, importer):
    shipment = _shipment(agency)
    link = _link_for(shipment)
    link.revoke()

    withdrawn = importer.get(reverse("portal-detail", args=[link.token]))
    assert withdrawn.status_code == 410
    assert "withdrawn" in withdrawn.data["detail"].lower()

    missing = importer.get(reverse("portal-detail", args=["00000000-0000-4000-8000-000000000000"]))
    assert missing.status_code == 404


# ---------------------------------------------------------------- portal writes


def test_a_document_uploaded_from_the_portal_lands_in_the_agents_queue(
    agency, agent, importer, settings, tmp_path
):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(agency)
    token = _link_for(shipment).token

    response = importer.post(
        reverse("portal-upload", args=[token]),
        {"document_type": "commercial_invoice", "file": _pdf()},
        format="multipart",
    )

    assert response.status_code == 201, response.data
    document = Document.objects.get(pk=response.data["id"])
    assert document.shipment == shipment
    assert document.uploaded_by is None
    assert response.data["label"] == "Commercial invoice"

    # The agent sees it in the shipment file…
    payload = agent.get(reverse("shipment-detail", args=[shipment.pk])).data
    assert [item["id"] for item in payload["documents"]] == [document.pk]
    # …and the file name stays out of the portal's own answer.
    assert set(response.data) == {"id", "document_type", "label", "filename", "uploaded_at"}


def test_a_portal_upload_must_be_a_pdf(agency, importer, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(agency)
    token = _link_for(shipment).token

    response = importer.post(
        reverse("portal-upload", args=[token]),
        {
            "document_type": "packing_list",
            "file": SimpleUploadedFile("list.txt", b"not a pdf", content_type="text/plain"),
        },
        format="multipart",
    )

    assert response.status_code == 400
    assert "file" in response.data
    assert not Document.objects.filter(shipment=shipment).exists()


def test_a_question_reaches_the_agent_and_raises_the_badge(agency, agent, importer):
    shipment = _shipment(agency)
    token = _link_for(shipment).token

    asked = importer.post(
        reverse("portal-question", args=[token]),
        {"body": "When will the goods be released?", "asked_by_name": "Amina"},
        format="json",
    )

    assert asked.status_code == 201, asked.data
    question = PortalQuestion.objects.get(shipment=shipment)
    assert question.body == "When will the goods be released?"
    assert question.asked_by_name == "Amina"

    feed = agent.get(reverse("notification-list"))
    assert feed.data["unread_count"] == 1
    notification = feed.data["notifications"][0]
    assert notification["kind"] == "portal_question"
    assert notification["unread"] is True
    assert notification["shipment_reference"] == shipment.reference
    assert "asked a question" in notification["title"]

    cleared = agent.post(reverse("notification-read"))
    assert cleared.data["unread_count"] == 0
    assert cleared.data["marked"] == 1
    assert agent.get(reverse("notification-list")).data["unread_count"] == 0
    assert AgentNotification.objects.get(shipment=shipment).read_at is not None


def test_an_upload_raises_the_badge_too(agency, agent, importer, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(agency)
    token = _link_for(shipment).token

    importer.post(
        reverse("portal-upload", args=[token]),
        {"document_type": "packing_list", "file": _pdf("packing-list.pdf")},
        format="multipart",
    )

    feed = agent.get(reverse("notification-list")).data
    assert feed["unread_count"] == 1
    assert feed["notifications"][0]["kind"] == "portal_upload"
    assert "uploaded a packing list" in feed["notifications"][0]["title"]


def test_the_badge_is_scoped_to_the_agents_workspace(db, agency, importer):
    shipment = _shipment(agency)
    token = _link_for(shipment).token
    importer.post(
        reverse("portal-question", args=[token]),
        {"body": "Is the IDF ready?"},
        format="json",
    )

    outsider = get_user_model().objects.create_user(username="rival-clerk")
    create_workspace_for_user(outsider, "Mombasa Brokers")
    rival = APIClient()
    rival.force_authenticate(user=outsider)

    assert rival.get(reverse("notification-list")).data["unread_count"] == 0


def test_a_withdrawn_link_can_no_longer_write(agency, importer, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    shipment = _shipment(agency)
    link = _link_for(shipment)
    link.revoke()

    upload = importer.post(
        reverse("portal-upload", args=[link.token]),
        {"document_type": "packing_list", "file": _pdf()},
        format="multipart",
    )
    question = importer.post(
        reverse("portal-question", args=[link.token]),
        {"body": "Hello?"},
        format="json",
    )

    assert upload.status_code == 410
    assert question.status_code == 410
    assert not Document.objects.filter(shipment=shipment).exists()
    assert not PortalQuestion.objects.filter(shipment=shipment).exists()


def test_the_portal_shows_the_questions_already_asked(agency, importer):
    shipment = _shipment(agency)
    token = _link_for(shipment).token
    importer.post(reverse("portal-question", args=[token]), {"body": "First?"}, format="json")

    body = importer.get(reverse("portal-detail", args=[token])).json()

    assert [item["body"] for item in body["questions"]] == ["First?"]
    assert body["questions"][0]["answered_at"] is None


def test_a_question_needs_some_text(agency, importer):
    shipment = _shipment(agency)
    token = _link_for(shipment).token

    response = importer.post(
        reverse("portal-question", args=[token]),
        {"body": "   "},
        format="json",
    )

    assert response.status_code == 400
    assert not PortalQuestion.objects.filter(shipment=shipment).exists()


def test_the_check_run_behind_the_blockers_is_the_latest_one(agency, importer):
    """A newer audit replaces the missing list the portal reads."""
    shipment = _checked_shipment(agency, omissions=("export_declaration",))
    token = _link_for(shipment).token
    assert importer.get(reverse("portal-detail", args=[token])).json()["blockers"]

    Document.objects.create(
        shipment=shipment,
        document_type="export_declaration",
        file="documents/tests/export_declaration.pdf",
        original_filename="export_declaration.pdf",
        file_hash="0" * 64,
    )
    from apps.documents.models import ExtractionRun
    from apps.documents.tests.support import field

    ExtractionRun.objects.create(
        document=Document.objects.filter(shipment=shipment, document_type="export_declaration").first(),
        extractor_used="fallback",
        fields={
            name: field(value)
            for name, value in {
                "hs_code": "8471500000",
                "product_name": "Laptops",
                "quantity": "10",
                "weight": "100",
                "weight_unit": "KG",
            }.items()
        },
    )
    latest = run_check_for_shipment(shipment)
    assert latest.rules_version == current_version()

    body = importer.get(reverse("portal-detail", args=[token])).json()

    assert body["missing_documents"] == []
    assert all(blocker["code"] != "missing:export_declaration" for blocker in body["blockers"])


def test_the_shipment_payload_keeps_the_link_out_of_other_workspace_files(db, agency):
    """A second workspace's clerk cannot even see that a link exists."""
    shipment = _shipment(agency)
    _link_for(shipment)
    outsider = get_user_model().objects.create_user(username="third-clerk")
    create_workspace_for_user(outsider, "Kisumu Clearing")
    rival = APIClient()
    rival.force_authenticate(user=outsider)

    assert rival.get(reverse("shipment-detail", args=[shipment.pk])).status_code == 404


def test_a_check_run_is_not_needed_for_a_readable_portal(agency, importer):
    """Three-state contract: the page renders before the audit exists."""
    shipment = _shipment(agency)
    token = _link_for(shipment).token

    body = importer.get(reverse("portal-detail", args=[token])).json()

    assert body["blockers"] == [
        {"code": "no_audit", "sentence": "Your agent has not checked this packet yet."}
    ]
    assert body["missing_documents"] == []
    assert body["landed_cost"] is None
    # The one thing that has happened is the arrival of the packet itself.
    assert [item["stage"] for item in body["audit_trail"]] == ["packet_received"]
    assert not CheckRun.objects.filter(shipment=shipment).exists()
