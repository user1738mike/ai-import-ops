"""The mail transport: IMAP polling, saved messages, and the ingest command.

The webhook is covered by ``test_api.py``; this module covers the path a real
mailbox takes, with a stand-in IMAP client so the suite needs no server.
"""

from __future__ import annotations

import imaplib
from email.message import EmailMessage

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from apps.accounts.models import InboxSettings, UserProfile, Workspace, WorkspaceMembership
from apps.inbox.models import InboxAttachment, InboxMessage, InboxStatus
from apps.inbox.services import mailbox as mailbox_module
from apps.inbox.services.mailbox import (
    MailboxError,
    fetch_imap,
    parse_message,
    read_eml,
)
from apps.inbox.tests.pdf_builder import build_pdf

PDF_BYTES = build_pdf(["COMMERCIAL INVOICE", "Invoice No: INV-2026-0042", "Total: 1200.00"])


@pytest.fixture(autouse=True)
def no_ai_provider(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""
    settings.AI_PROVIDER = ""


@pytest.fixture(autouse=True)
def scratch_media(settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path / "media"


@pytest.fixture
def workspace(db):
    user = get_user_model().objects.create_user(username="mailbox-owner", password="x")
    workspace = Workspace.objects.create(name="Coast Customs", created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=user, role=WorkspaceMembership.Role.OWNER
    )
    UserProfile.objects.create(user=user, company_name=workspace.name, default_workspace=workspace)
    return workspace


@pytest.fixture
def imap_settings(workspace):
    row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
    row.mode = InboxSettings.Mode.IMAP
    row.imap_host = "imap.agency.co.ke"
    row.imap_port = 993
    row.imap_username = "docs@agency.co.ke"
    row.imap_password = "app-password"
    row.save()
    return row


def raw_message(
    *,
    subject: str = "Invoice for December",
    message_id: str = "<mail-1@supplier.cn>",
    sender: str = "billing@supplier.cn",
    with_pdf: bool = True,
) -> bytes:
    message = EmailMessage()
    message["From"] = sender
    message["To"] = "inbox+token@inbox.ai-import-ops.co.ke"
    message["Subject"] = subject
    message["Message-ID"] = message_id
    message["Date"] = "Sat, 26 Dec 2026 09:00:00 +0300"
    message.set_content("Please find the invoice attached.")
    if with_pdf:
        message.add_attachment(
            PDF_BYTES,
            maintype="application",
            subtype="pdf",
            filename="invoice.pdf",
        )
    return message.as_bytes()


class FakeImap:
    """Records what the poller asked for, so the suite can assert on it."""

    def __init__(self, messages: dict[bytes, bytes], search_status: str = "OK"):
        self.messages = messages
        self.search_status = search_status
        self.calls: list[tuple[str, tuple]] = []
        self.closed = False
        self.logged_out = False

    def login(self, username: str, password: str):
        self.calls.append(("login", (username, password)))
        return "OK", [b"logged in"]

    def select(self, mailbox: str = "INBOX"):
        self.calls.append(("select", (mailbox,)))
        return "OK", [b"1"]

    def search(self, charset, criteria):
        self.calls.append(("search", (charset, criteria)))
        return self.search_status, [b" ".join(self.messages.keys())]

    def fetch(self, message_id: bytes, spec: str):
        self.calls.append(("fetch", (message_id, spec)))
        payload = self.messages.get(message_id)
        if payload is None:
            return "NO", [None]
        return "OK", [(b"1 (BODY[] {%d}" % len(payload), payload), b")"]

    def close(self):
        self.closed = True
        return "OK", [b"closed"]

    def logout(self):
        self.logged_out = True
        return "BYE", [b"bye"]


def install_fake(monkeypatch, client: FakeImap) -> FakeImap:
    monkeypatch.setattr(mailbox_module.imaplib, "IMAP4_SSL", lambda host, port: client)
    return client


# --- parsing ---------------------------------------------------------------


def test_a_saved_message_keeps_its_envelope_and_its_pdf(tmp_path):
    path = tmp_path / "forwarded.eml"
    path.write_bytes(raw_message())

    mail = read_eml(path)

    assert mail.message_id == "<mail-1@supplier.cn>"
    assert mail.from_email == "billing@supplier.cn"
    assert mail.subject == "Invoice for December"
    assert mail.files[0].filename == "invoice.pdf"
    assert mail.files[0].content.startswith(b"%PDF")
    assert mail.raw_headers["to"].startswith("inbox+")


def test_a_message_without_a_pdf_is_parsed_but_carries_no_files():
    mail = parse_message(raw_message(with_pdf=False))

    assert mail.has_pdf is False
    assert mail.files == ()


def test_an_awful_date_falls_back_to_now():
    raw = raw_message().replace(b"Sat, 26 Dec 2026 09:00:00 +0300", b"not a date at all")

    mail = parse_message(raw)

    assert mail.received_at <= timezone.now()


# --- IMAP polling ----------------------------------------------------------


def test_polling_peeks_at_unseen_mail_and_never_marks_it_read(imap_settings, monkeypatch):
    client = install_fake(
        monkeypatch,
        FakeImap({b"4": raw_message(), b"5": raw_message(message_id="<mail-2@supplier.cn>")}),
    )

    mails = fetch_imap(imap_settings, limit=10)

    assert [mail.message_id for mail in mails] == [
        "<mail-1@supplier.cn>",
        "<mail-2@supplier.cn>",
    ]
    assert ("search", (None, "UNSEEN")) in client.calls
    # RFC822 would set \Seen on the server; BODY.PEEK[] is the whole point.
    fetch_specs = [call[1][1] for call in client.calls if call[0] == "fetch"]
    assert fetch_specs == ["(BODY.PEEK[])"] * 2
    assert client.closed is True
    assert client.logged_out is True


def test_polling_reads_only_the_last_n_messages(imap_settings, monkeypatch):
    messages = {
        str(index).encode(): raw_message(message_id=f"<mail-{index}@supplier.cn>")
        for index in range(1, 6)
    }
    install_fake(monkeypatch, FakeImap(messages))

    mails = fetch_imap(imap_settings, limit=2)

    assert [mail.message_id for mail in mails] == [
        "<mail-4@supplier.cn>",
        "<mail-5@supplier.cn>",
    ]


def test_polling_without_credentials_is_refused(workspace, monkeypatch):
    row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
    monkeypatch.setattr(
        mailbox_module.imaplib,
        "IMAP4_SSL",
        lambda *args: pytest.fail("A mailbox with no credentials must not be dialled."),
    )

    with pytest.raises(MailboxError, match="no IMAP host"):
        fetch_imap(row)


def test_a_refused_login_becomes_a_mailbox_error(imap_settings, monkeypatch):
    class Refusing(FakeImap):
        def login(self, username: str, password: str):
            raise imaplib.IMAP4.error("authentication failed")

    install_fake(monkeypatch, Refusing({}))

    with pytest.raises(MailboxError, match="Could not sign in"):
        fetch_imap(imap_settings)


def test_a_refused_search_becomes_a_mailbox_error(imap_settings, monkeypatch):
    client = install_fake(monkeypatch, FakeImap({}, search_status="NO"))

    with pytest.raises(MailboxError, match="refused the UNSEEN search"):
        fetch_imap(imap_settings)
    assert client.closed is True


# --- the management command ------------------------------------------------


def eml_file(tmp_path, **kwargs):
    path = tmp_path / "forwarded.eml"
    path.write_bytes(raw_message(**kwargs))
    return path


@pytest.mark.django_db
def test_the_eml_path_stores_and_triages_a_message(workspace, tmp_path):
    InboxSettings.objects.get_or_create(workspace=workspace)
    path = eml_file(tmp_path)

    call_command("ingest_inbox", workspace=workspace.pk, eml=str(path), stdout=Silent())
    again = Silent()
    call_command("ingest_inbox", workspace=workspace.pk, eml=str(path), stdout=again)

    message = InboxMessage.objects.get()
    assert message.workspace == workspace
    assert message.source == "forward"
    assert message.attachment_count == 1
    assert message.attachments.get().document_type == "commercial_invoice"
    # The second run is a duplicate, not a second message.
    assert InboxMessage.objects.count() == 1
    assert "Already ingested" in again.text
    row = InboxSettings.objects.get(workspace=workspace)
    assert row.last_ingested_at is not None


@pytest.mark.django_db
def test_a_dry_run_reports_without_writing(workspace, tmp_path):
    path = eml_file(tmp_path)

    out = Silent()
    call_command("ingest_inbox", workspace=workspace.pk, eml=str(path), dry_run=True, stdout=out)

    assert InboxMessage.objects.count() == 0
    assert InboxAttachment.objects.count() == 0
    assert "Would ingest" in out.text
    assert "1 message(s) would be ingested" in out.text
    row, _created = InboxSettings.objects.get_or_create(workspace=workspace)
    assert row.last_ingested_at is None


@pytest.mark.django_db
def test_a_message_without_a_pdf_is_skipped_with_a_reason(workspace, tmp_path):
    path = eml_file(tmp_path, with_pdf=False)

    out = Silent()
    call_command("ingest_inbox", workspace=workspace.pk, eml=str(path), stdout=out)

    assert InboxMessage.objects.count() == 0
    assert "no PDF attached" in out.text


@pytest.mark.django_db
def test_the_imap_route_stores_what_the_mailbox_returned(workspace, imap_settings, monkeypatch):
    install_fake(
        monkeypatch,
        FakeImap({b"7": raw_message(subject="Packing list", message_id="<mail-7@supplier.cn>")}),
    )

    out = Silent()
    call_command("ingest_inbox", workspace=workspace.pk, imap=True, stdout=out)

    message = InboxMessage.objects.get()
    assert message.source == "imap"
    assert message.subject == "Packing list"
    assert message.status == InboxStatus.CLASSIFIED
    imap_settings.refresh_from_db()
    assert imap_settings.last_ingested_at is not None


@pytest.mark.django_db
def test_an_empty_poll_says_so(workspace, imap_settings, monkeypatch):
    install_fake(monkeypatch, FakeImap({}))

    out = Silent()
    call_command("ingest_inbox", workspace=workspace.pk, imap=True, stdout=out)

    assert "No unseen mail." in out.text
    assert InboxMessage.objects.count() == 0


@pytest.mark.django_db
def test_a_forwarding_only_workspace_cannot_be_polled(workspace):
    InboxSettings.objects.get_or_create(workspace=workspace)

    with pytest.raises(CommandError, match="forwarding address"):
        call_command("ingest_inbox", workspace=workspace.pk)


@pytest.mark.django_db
def test_polling_a_workspace_with_no_settings_is_refused(workspace):
    with pytest.raises(CommandError, match="no inbox settings"):
        call_command("ingest_inbox", workspace=workspace.pk)


@pytest.mark.django_db
def test_a_mailbox_failure_surfaces_as_a_command_error(workspace, imap_settings, monkeypatch):
    def refuse(*_args, **_kwargs):
        raise MailboxError("Could not sign in to the mailbox: bad credentials")

    monkeypatch.setattr("apps.inbox.management.commands.ingest_inbox.fetch_imap", refuse)

    with pytest.raises(CommandError, match="bad credentials"):
        call_command("ingest_inbox", workspace=workspace.pk, imap=True)


@pytest.mark.django_db
def test_an_unknown_workspace_is_refused():
    with pytest.raises(CommandError, match="No workspace with id 999"):
        call_command("ingest_inbox", workspace=999)


class Silent:
    """A stdout sink that keeps the text, so assertions can read it."""

    def __init__(self) -> None:
        self.text = ""

    def write(self, message: str) -> None:
        self.text += message

    def flush(self) -> None:
        pass
