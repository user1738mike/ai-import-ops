"""Read a mailbox, or a saved message, into attachments.

Two transports, one shape. IMAP is the direct path (opt-in, credentialed); a
saved ``.eml`` is what a forwarding provider hands over, and is also the only
way to exercise the email path in a test without a mail server.
"""

from __future__ import annotations

import email
import imaplib
import logging
from dataclasses import dataclass, field
from datetime import datetime
from email.message import Message
from email.policy import default as default_policy
from pathlib import Path

from dateutil import parser as date_parser
from django.utils import timezone

from apps.inbox.services.ingest import IncomingFile

logger = logging.getLogger(__name__)

PDF_CONTENT_TYPE = "application/pdf"


class MailboxError(RuntimeError):
    """The mailbox could not be read at all (bad credentials, no connection)."""


@dataclass(frozen=True)
class ParsedMail:
    """One email, ready to become an InboxMessage."""

    message_id: str
    from_email: str
    subject: str
    received_at: datetime
    raw_headers: dict
    files: tuple[IncomingFile, ...] = field(default_factory=tuple)

    @property
    def has_pdf(self) -> bool:
        return bool(self.files)


def _received_at(message: Message) -> datetime:
    raw = message.get("Date")
    if raw:
        try:
            parsed = date_parser.parse(raw)
            if timezone.is_naive(parsed):
                parsed = timezone.make_aware(parsed, timezone.get_current_timezone())
            return parsed
        except (TypeError, ValueError, OverflowError):
            pass
    return timezone.now()


def _pdf_attachments(message: Message) -> tuple[IncomingFile, ...]:
    files: list[IncomingFile] = []
    for part in message.walk():
        if part.get_content_maintype() == "multipart":
            continue
        content_type = part.get_content_type()
        filename = part.get_filename() or ""
        if content_type != PDF_CONTENT_TYPE and not filename.lower().endswith(".pdf"):
            continue
        payload = part.get_payload(decode=True) or b""
        if not payload:
            continue
        files.append(
            IncomingFile(
                filename=filename or "attachment.pdf",
                content=payload,
                content_type=PDF_CONTENT_TYPE,
            )
        )
    return tuple(files)


def parse_message(raw: bytes) -> ParsedMail:
    """Parse one RFC 822 message into headers plus its PDF attachments."""
    message = email.message_from_bytes(raw, policy=default_policy)
    headers = {
        key.lower(): str(value)
        for key, value in message.items()
        if key.lower() in {"from", "to", "subject", "date", "message-id", "reply-to"}
    }
    return ParsedMail(
        message_id=str(message.get("Message-ID") or "").strip(),
        from_email=str(message.get("From") or "").strip()[:255],
        subject=str(message.get("Subject") or "").strip()[:512],
        received_at=_received_at(message),
        raw_headers=headers,
        files=_pdf_attachments(message),
    )


def read_eml(path: str | Path) -> ParsedMail:
    """Read a saved message from disk — the forwarding path, offline."""
    return parse_message(Path(path).read_bytes())


def fetch_imap(settings_row, *, limit: int = 20) -> list[ParsedMail]:
    r"""Pull unseen messages from the workspace's IMAP mailbox.

    Only the envelope and attachments leave the server, and ``BODY.PEEK[]`` is
    deliberate: plain ``RFC822`` sets \Seen on the mailbox, so a crash between
    fetch and store would leave a packet permanently unread by us *and* by the
    clerk's mail client. Peeking means a failed ingest simply re-reads.
    """
    if not settings_row.imap_configured:
        raise MailboxError("This workspace has no IMAP host, username, or password configured.")
    port = settings_row.imap_port or 993
    try:
        client = imaplib.IMAP4_SSL(settings_row.imap_host, port)
        client.login(settings_row.imap_username, settings_row.imap_password)
    except (imaplib.IMAP4.error, OSError) as exc:
        raise MailboxError(f"Could not sign in to the mailbox: {exc}") from exc

    parsed: list[ParsedMail] = []
    try:
        client.select("INBOX")
        status, data = client.search(None, "UNSEEN")
        if status != "OK":
            raise MailboxError("The mailbox refused the UNSEEN search.")
        ids = (data[0] or b"").split()[-limit:]
        for message_id in ids:
            status, payload = client.fetch(message_id, "(BODY.PEEK[])")
            if status != "OK" or not payload:
                continue
            raw = next(
                (part[1] for part in payload if isinstance(part, tuple) and len(part) > 1),
                b"",
            )
            if raw:
                parsed.append(parse_message(raw))
    finally:
        try:
            client.close()
        except imaplib.IMAP4.error:
            pass
        client.logout()
    return parsed
