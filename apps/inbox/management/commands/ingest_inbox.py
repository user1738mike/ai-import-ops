"""`manage.py ingest_inbox` — pull a mailbox, or one saved message, into the inbox.

    python manage.py ingest_inbox --workspace 2 --eml /tmp/forwarded.eml
    python manage.py ingest_inbox --workspace 2 --imap --limit 10

The IMAP path needs an inbox settings row with host, username, and password. The
``--eml`` path is the same code with a saved message instead of a socket, which
is how the forwarding provider's delivery looks once it is written to disk.
"""

from __future__ import annotations

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import InboxSettings, Workspace
from apps.inbox.models import InboxSource
from apps.inbox.services.ingest import create_message, process_inbox_message
from apps.inbox.services.mailbox import MailboxError, fetch_imap, read_eml


class Command(BaseCommand):
    help = "Ingest inbox mail (IMAP or a saved .eml) and triage it."

    def add_arguments(self, parser):
        parser.add_argument("--workspace", type=int, help="Workspace id to ingest into.")
        parser.add_argument(
            "--eml",
            help="Read one saved RFC 822 message instead of connecting to IMAP.",
        )
        parser.add_argument(
            "--imap",
            action="store_true",
            help="Poll the workspace's IMAP mailbox (the default when --eml is omitted).",
        )
        parser.add_argument(
            "--limit",
            type=int,
            default=20,
            help="How many unseen messages to read in one poll (default 20).",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Read and report, but write nothing.",
        )

    def handle(self, *args, **options):
        workspace = self._workspace(options.get("workspace"))
        eml = options.get("eml")

        if eml:
            mail = read_eml(eml)
            mails = [mail]
        else:
            settings_row = InboxSettings.objects.filter(workspace=workspace).first()
            if settings_row is None:
                raise CommandError(
                    "This workspace has no inbox settings. Open Settings → Inbox first."
                )
            if options.get("imap") or settings_row.mode == InboxSettings.Mode.IMAP:
                try:
                    mails = fetch_imap(settings_row, limit=options["limit"])
                except MailboxError as exc:
                    raise CommandError(str(exc)) from exc
            else:
                raise CommandError(
                    "Nothing to poll: this workspace uses a forwarding address. "
                    "Pass --eml to ingest a saved message."
                )

        if not mails:
            self.stdout.write("No unseen mail.")
            return

        source = InboxSource.FORWARD if eml else InboxSource.IMAP
        created = duplicates = empty = would_ingest = 0
        for mail in mails:
            if not mail.has_pdf:
                empty += 1
                self.stdout.write(self.style.WARNING(f"Skipped “{mail.subject}”: no PDF attached."))
                continue
            if options["dry_run"]:
                would_ingest += 1
                self.stdout.write(f"Would ingest “{mail.subject}” with {len(mail.files)} PDF(s).")
                continue
            message = create_message(
                workspace=workspace,
                source=source,
                from_email=mail.from_email,
                subject=mail.subject,
                message_id=mail.message_id,
                received_at=mail.received_at,
                raw_headers=mail.raw_headers,
                files=list(mail.files),
                classify=False,
            )
            if message is None:
                duplicates += 1
                self.stdout.write(self.style.WARNING(f"Already ingested “{mail.subject}”."))
                continue
            triage = process_inbox_message(message)
            created += 1
            self.stdout.write(
                f"{message.pk}: “{message.subject}” — {message.attachment_count} attachment(s). "
                f"{triage.status}: {triage.reason}"
            )

        if options["dry_run"]:
            # A dry run writes nothing, not even last_ingested_at, so the count it
            # reports must say "would" rather than claim an ingest that never happened.
            self.stdout.write(
                self.style.SUCCESS(
                    f"Dry run: {would_ingest} message(s) would be ingested, "
                    f"{empty} skipped for having no PDF."
                )
            )
            return

        settings_row = InboxSettings.objects.filter(workspace=workspace).first()
        if settings_row is not None:
            settings_row.last_ingested_at = timezone.now()
            settings_row.save(update_fields=["last_ingested_at"])
        self.stdout.write(
            self.style.SUCCESS(
                f"Ingested {created}, duplicates {duplicates}, without PDFs {empty}."
            )
        )

    def _workspace(self, workspace_id: int | None) -> Workspace:
        if workspace_id is None:
            workspace = Workspace.objects.order_by("pk").first()
            if workspace is None:
                raise CommandError("No workspace exists yet.")
            return workspace
        workspace = Workspace.objects.filter(pk=workspace_id).first()
        if workspace is None:
            raise CommandError(f"No workspace with id {workspace_id}.")
        return workspace
