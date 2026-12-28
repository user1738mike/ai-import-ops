"""End-to-end inbox: webhook, queue, and the three ways to empty it."""

from __future__ import annotations

from email.message import EmailMessage

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import InboxSettings, UserProfile, Workspace, WorkspaceMembership
from apps.inbox.models import InboxAttachment, InboxMessage, InboxStatus
from apps.inbox.tests.pdf_builder import build_pdf
from apps.shipments.models import Shipment

BILL_LINES = [
    "BILL OF LADING",
    "B/L No: MSCU9048210",
    "Container No: MSKU9048211",
    "Consignee Name: NAIROBI RETAIL LTD",
    "Port of Loading: CNSHA",
    "Port of Discharge: KEMBA",
    "ATA: 12/03/2026",
]
WEAK_LINES = ["HS Code: 8471500000"]


@pytest.fixture(autouse=True)
def no_ai_provider(settings):
    """Classification and extraction stay deterministic in the suite."""
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""
    settings.AI_PROVIDER = ""


@pytest.fixture
def workspace_owner(db):
    user = get_user_model().objects.create_user(username="inbox-owner", password="x")
    workspace = Workspace.objects.create(name="Coast Customs", created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=user, role=WorkspaceMembership.Role.OWNER
    )
    UserProfile.objects.create(user=user, company_name=workspace.name, default_workspace=workspace)
    return workspace, user


@pytest.fixture
def api_client(workspace_owner):
    _workspace, user = workspace_owner
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def forward_address(workspace) -> str:
    settings_row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
    return settings_row.forward_address


def post_pdf(
    *,
    address: str,
    lines: list[str] | None = None,
    filename: str = "bill-of-lading.pdf",
    subject: str = "Packet for clearance",
    message_id: str = "<packet-1@example.co.ke>",
):
    upload = SimpleUploadedFile(
        filename, build_pdf(lines or BILL_LINES), content_type="application/pdf"
    )
    return APIClient().post(
        reverse("inbox-forward"),
        {
            "to": address,
            "from_email": "ops@forwarder.co.ke",
            "subject": subject,
            "message_id": message_id,
            "files": [upload],
        },
        format="multipart",
    )


# --- the webhook -----------------------------------------------------------


@pytest.mark.django_db
def test_a_forwarded_pdf_becomes_a_classified_message_and_a_reviewed_draft(workspace_owner):
    workspace, _user = workspace_owner

    response = post_pdf(address=forward_address(workspace))

    assert response.status_code == 201, response.data
    message = InboxMessage.objects.get(pk=response.data["id"])
    assert message.workspace == workspace
    assert message.source == "forward"
    assert message.attachment_count == 1
    attachment = message.attachments.get()
    assert attachment.document_type == "bill_of_lading"
    assert attachment.classification_confidence is not None
    assert float(attachment.classification_confidence) >= 0.8

    # Nothing carried that B/L, so the inbox opened a draft and said so.
    shipment = Shipment.objects.get(created_from_inbox=True)
    assert message.matched_shipment_id == shipment.pk
    assert shipment.bill_or_awb_number == "MSCU9048210"
    assert shipment.port_of_discharge == "KEMBA"
    assert response.data["triage"]["created_shipment"] == shipment.reference


@pytest.mark.django_db
def test_a_forwarded_pdf_against_an_unknown_address_is_refused(workspace_owner):
    response = post_pdf(address="inbox+00000000-0000-0000-0000-000000000000@inbox.test")

    assert response.status_code == 400
    assert "to" in response.data
    assert InboxMessage.objects.count() == 0


@pytest.mark.django_db
def test_a_forwarded_message_without_a_pdf_is_refused(workspace_owner):
    workspace, _user = workspace_owner
    client = APIClient()

    response = client.post(
        reverse("inbox-forward"),
        {"to": forward_address(workspace), "subject": "No attachments"},
        format="multipart",
    )

    assert response.status_code == 400
    assert "files" in response.data


@pytest.mark.django_db
def test_the_same_message_id_is_not_stored_twice(workspace_owner):
    workspace, _user = workspace_owner
    address = forward_address(workspace)

    assert post_pdf(address=address).status_code == 201
    again = post_pdf(address=address)

    assert again.status_code == 400
    assert InboxMessage.objects.count() == 1


# --- the queue -------------------------------------------------------------


@pytest.mark.django_db
def test_the_queue_lists_unprocessed_mail_with_a_suggestion(workspace_owner, api_client):
    workspace, user = workspace_owner
    existing = Shipment.objects.create(
        reference="SHP-TEST-0142",
        importer_name="Nairobi Retail Ltd",
        bill_or_awb_number="MSCU9048210",
        workspace=workspace,
        created_by=user,
    )
    post_pdf(address=forward_address(workspace))

    response = api_client.get(reverse("inbox-list"))

    assert response.status_code == 200
    assert response.data["counts"]["waiting"] == 1
    message = response.data["results"][0]
    assert message["suggested_match"]["shipment_id"] == existing.pk
    assert "SHP-TEST-0142" in message["suggested_match"]["label"]
    assert message["attachments"][0]["document_type_label"] == "Bill of lading"
    assert message["attachments"][0]["preview_url"].endswith("/file/")
    # A suggestion is not an assignment.
    assert Shipment.objects.filter(created_from_inbox=True).count() == 0


@pytest.mark.django_db
def test_the_queue_is_empty_before_anything_arrives(api_client):
    response = api_client.get(reverse("inbox-list"))

    assert response.status_code == 200
    assert response.data["results"] == []
    assert response.data["counts"] == {"unprocessed": 0, "waiting": 0, "attachments": 0}


# --- turning mail into shipments ------------------------------------------


@pytest.mark.django_db
def test_create_shipment_from_documents_yields_a_real_register_entry(workspace_owner, api_client):
    workspace, _user = workspace_owner
    created = post_pdf(
        address=forward_address(workspace),
        lines=WEAK_LINES,
        filename="scan-0001.pdf",
    )
    assert created.status_code == 201
    message_id = created.data["id"]
    # A single weak keyword is not confident enough for a draft.
    assert Shipment.objects.count() == 0

    response = api_client.post(
        reverse("inbox-create-shipment", args=[message_id]),
        {"importer_name": "Mombasa Imports Ltd"},
        format="json",
    )

    assert response.status_code == 201, response.data
    shipment_id = response.data["shipment"]["id"]
    assert response.data["shipment"]["created_from_inbox"] is True
    assert response.data["message"]["status"] == InboxStatus.MATCHED

    register = api_client.get(reverse("shipment-list"))
    assert shipment_id in [row["id"] for row in register.data["results"]]
    shipment = Shipment.objects.get(pk=shipment_id)
    assert shipment.documents.count() == 1
    assert shipment.documents.get().document_type == "commercial_invoice"
    attachment = InboxAttachment.objects.get(pk=response.data["message"]["attachments"][0]["id"])
    assert attachment.extraction_run is not None


@pytest.mark.django_db
def test_attach_files_the_documents_against_an_existing_shipment(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = Shipment.objects.create(
        reference="SHP-TEST-0200",
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
    )
    created = post_pdf(address=forward_address(workspace), lines=WEAK_LINES, filename="scan.pdf")
    message_id = created.data["id"]

    response = api_client.post(
        reverse("inbox-attach", args=[message_id]),
        {"shipment_id": shipment.pk},
        format="json",
    )

    assert response.status_code == 200, response.data
    assert response.data["documents_attached"] == 1
    assert shipment.documents.count() == 1
    message = InboxMessage.objects.get(pk=message_id)
    assert message.status == InboxStatus.MATCHED
    assert message.matched_shipment_id == shipment.pk


@pytest.mark.django_db
def test_attaching_to_another_workspaces_shipment_is_not_found(workspace_owner, api_client):
    created = post_pdf(address=forward_address(workspace_owner[0]), lines=WEAK_LINES)

    response = api_client.post(
        reverse("inbox-attach", args=[created.data["id"]]),
        {"shipment_id": 999_999},
        format="json",
    )

    assert response.status_code == 404


@pytest.mark.django_db
def test_reclassify_overrides_the_classifier(workspace_owner, api_client):
    workspace, _user = workspace_owner
    created = post_pdf(address=forward_address(workspace), lines=WEAK_LINES, filename="scan.pdf")
    attachment_id = created.data["attachments"][0]["id"]

    response = api_client.post(
        reverse("inbox-attachment-reclassify", args=[attachment_id]),
        {"document_type": "packing_list"},
        format="json",
    )

    assert response.status_code == 200, response.data
    assert response.data["attachment"]["document_type"] == "packing_list"
    assert response.data["attachment"]["classification_confidence"] == 1.0
    assert InboxAttachment.objects.get(pk=attachment_id).document_type == "packing_list"


@pytest.mark.django_db
def test_reclassify_rejects_a_type_outside_the_taxonomy(workspace_owner, api_client):
    workspace, _user = workspace_owner
    created = post_pdf(address=forward_address(workspace), lines=WEAK_LINES, filename="scan.pdf")

    response = api_client.post(
        reverse("inbox-attachment-reclassify", args=[created.data["attachments"][0]["id"]]),
        {"document_type": "shipping_note"},
        format="json",
    )

    assert response.status_code == 400
    assert "document_type" in response.data


@pytest.mark.django_db
def test_an_unclassified_attachment_cannot_be_attached(workspace_owner, api_client):
    workspace, user = workspace_owner
    shipment = Shipment.objects.create(
        reference="SHP-TEST-0300",
        importer_name="Nairobi Retail Ltd",
        workspace=workspace,
        created_by=user,
    )
    created = post_pdf(
        address=forward_address(workspace), lines=["Nothing in particular"], filename="scan.pdf"
    )
    assert created.data["attachments"][0]["document_type"] == ""

    response = api_client.post(
        reverse("inbox-attach", args=[created.data["id"]]),
        {"shipment_id": shipment.pk},
        format="json",
    )

    assert response.status_code == 400
    assert "Classify these documents first" in str(response.data)


@pytest.mark.django_db
def test_dismiss_removes_the_message_from_the_queue(workspace_owner, api_client):
    workspace, _user = workspace_owner
    created = post_pdf(address=forward_address(workspace))

    response = api_client.delete(reverse("inbox-message-dismiss", args=[created.data["id"]]))

    assert response.status_code == 204
    assert api_client.get(reverse("inbox-list")).data["results"] == []
    assert InboxMessage.objects.get(pk=created.data["id"]).status == InboxStatus.DISMISSED


@pytest.mark.django_db
def test_the_attachment_file_is_served_back_as_a_pdf(workspace_owner, api_client):
    workspace, _user = workspace_owner
    created = post_pdf(address=forward_address(workspace))
    attachment_id = created.data["attachments"][0]["id"]

    response = api_client.get(reverse("inbox-attachment-file", args=[attachment_id]))

    assert response.status_code == 200
    assert response["Content-Type"] == "application/pdf"
    assert b"".join(response.streaming_content).startswith(b"%PDF")


# --- settings --------------------------------------------------------------


@pytest.mark.django_db
def test_inbox_settings_default_to_the_forwarding_address(api_client, workspace_owner):
    workspace, _user = workspace_owner

    response = api_client.get(reverse("inbox-settings"))

    assert response.status_code == 200
    assert response.data["mode"] == "forward"
    assert response.data["forward_address"].startswith("inbox+")
    assert response.data["forward_address"].endswith("@inbox.ai-import-ops.co.ke")
    assert response.data["imap_configured"] is False
    assert response.data["imap"]["password_set"] is False


@pytest.mark.django_db
def test_imap_cannot_be_selected_without_credentials(api_client):
    response = api_client.patch(reverse("inbox-settings"), {"mode": "imap"}, format="json")

    assert response.status_code == 400
    assert "imap" in response.data


@pytest.mark.django_db
def test_imap_credentials_are_stored_and_never_returned(api_client, workspace_owner):
    workspace, _user = workspace_owner

    response = api_client.patch(
        reverse("inbox-settings"),
        {
            "mode": "imap",
            "imap": {
                "host": "imap.forwarder.co.ke",
                "port": 993,
                "username": "documents@forwarder.co.ke",
                "password": "not-returned",
            },
        },
        format="json",
    )

    assert response.status_code == 200, response.data
    assert response.data["imap_configured"] is True
    assert response.data["imap"]["password_set"] is True
    assert "not-returned" not in str(response.data)
    assert InboxSettings.objects.get(workspace=workspace).imap_host == "imap.forwarder.co.ke"


# --- the management command -----------------------------------------------


def _eml_bytes(lines: list[str], *, message_id: str = "<eml-1@forwarder.co.ke>") -> bytes:
    message = EmailMessage()
    message["From"] = "ops@forwarder.co.ke"
    message["To"] = "inbox@ai-import-ops.co.ke"
    message["Subject"] = "Forwarded packet"
    message["Message-ID"] = message_id
    message["Date"] = "Sat, 27 Dec 2026 09:00:00 +0300"
    message.set_content("Documents attached.")
    message.add_attachment(
        build_pdf(lines),
        maintype="application",
        subtype="pdf",
        filename="bill-of-lading.pdf",
    )
    return message.as_bytes()


@pytest.mark.django_db
def test_the_command_ingests_a_saved_message_and_skips_the_duplicate(tmp_path, workspace_owner):
    workspace, _user = workspace_owner
    path = tmp_path / "forwarded.eml"
    path.write_bytes(_eml_bytes(BILL_LINES))

    call_command("ingest_inbox", "--workspace", str(workspace.pk), "--eml", str(path), "--dry-run")
    assert InboxMessage.objects.count() == 0

    call_command("ingest_inbox", "--workspace", str(workspace.pk), "--eml", str(path))
    assert InboxMessage.objects.count() == 1
    message = InboxMessage.objects.get()
    assert message.source == "forward"
    assert message.attachments.get().document_type == "bill_of_lading"

    call_command("ingest_inbox", "--workspace", str(workspace.pk), "--eml", str(path))
    assert InboxMessage.objects.count() == 1


@pytest.mark.django_db
def test_the_command_reports_a_mailbox_that_cannot_be_polled(workspace_owner):
    from django.core.management.base import CommandError

    workspace, _user = workspace_owner
    with pytest.raises(CommandError):
        call_command("ingest_inbox", "--workspace", str(workspace.pk))


# --- the failure paths a provider or a clerk will actually hit ---------------


@pytest.mark.django_db
def test_a_pdf_over_the_size_cap_is_refused(workspace_owner, monkeypatch):
    workspace, _user = workspace_owner
    monkeypatch.setattr("apps.inbox.views.MAX_FORWARD_BYTES", 10)

    response = post_pdf(address=forward_address(workspace))

    assert response.status_code == 400
    assert "is larger than" in str(response.data["files"])
    assert InboxMessage.objects.count() == 0


@pytest.mark.django_db
def test_an_unknown_mode_is_refused(api_client):
    response = api_client.patch(
        reverse("inbox-settings"), {"mode": "carrier-pigeon"}, format="json"
    )

    assert response.status_code == 400
    assert "Choose one of" in str(response.data["mode"])


@pytest.mark.django_db
def test_a_non_numeric_imap_port_is_refused(api_client, workspace_owner):
    response = api_client.patch(
        reverse("inbox-settings"),
        {"imap": {"host": "imap.forwarder.co.ke", "port": "not-a-port"}},
        format="json",
    )

    assert response.status_code == 400
    assert "Use a port number" in str(response.data["imap.port"])


@pytest.mark.django_db
def test_an_unknown_message_id_is_not_found(api_client):
    for route, payload in (
        ("inbox-create-shipment", {"importer_name": "Mombasa Imports Ltd"}),
        ("inbox-attach", {"shipment_id": 1}),
    ):
        response = api_client.post(reverse(route, args=[9999]), payload, format="json")
        assert response.status_code == 404, route


@pytest.mark.django_db
def test_another_workspaces_message_is_invisible(api_client, workspace_owner):
    from apps.accounts.models import InboxSettings as Settings

    other_user = get_user_model().objects.create_user(username="other-clerk", password="x")
    other_workspace = Workspace.objects.create(name="Rival Customs", created_by=other_user)
    other_address = Settings.objects.create(workspace=other_workspace).forward_address
    created = post_pdf(address=other_address, message_id="<rival-1@example.co.ke>")

    assert created.status_code == 201
    listed = api_client.get(reverse("inbox-list"))
    assert listed.data["results"] == []
    attachment_id = created.data["attachments"][0]["id"]
    assert api_client.get(reverse("inbox-attachment-file", args=[attachment_id])).status_code == 404
    assert (
        api_client.delete(reverse("inbox-message-dismiss", args=[created.data["id"]])).status_code
        == 404
    )


@pytest.mark.django_db
def test_a_file_missing_from_disk_is_a_404(api_client, workspace_owner):
    workspace, _user = workspace_owner
    created = post_pdf(address=forward_address(workspace))
    attachment = InboxAttachment.objects.get(pk=created.data["attachments"][0]["id"])
    attachment.file.storage.delete(attachment.file.name)

    response = api_client.get(reverse("inbox-attachment-file", args=[attachment.pk]))

    assert response.status_code == 404
    assert "no longer on disk" in str(response.data["detail"])


@pytest.mark.django_db
def test_a_caller_with_no_workspace_sees_an_empty_inbox():
    lone = get_user_model().objects.create_user(username="no-workspace", password="x")
    client = APIClient()
    client.force_authenticate(user=lone)

    response = client.get(reverse("inbox-list"))

    assert response.status_code == 200
    assert response.data["results"] == []
    assert response.data["counts"] == {"unprocessed": 0, "waiting": 0, "attachments": 0}
