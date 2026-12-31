"""Remove stored document files that no ``Document`` row references."""

from __future__ import annotations

import logging
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand

from apps.documents.models import Document

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    """Delete files under ``media/documents/`` with no matching Document row."""

    help = "Delete orphaned files from media/documents/ (supports --dry-run)."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="List orphaned files and the count that would be deleted.",
        )

    def handle(self, *args, **options) -> None:
        dry_run = bool(options["dry_run"])
        media_root = Path(settings.MEDIA_ROOT)
        documents_root = media_root / "documents"
        if not documents_root.is_dir():
            self.stdout.write("Deleted 0 orphaned file(s).")
            logger.info("cleanup_orphan_media: 0 orphaned file(s) under %s", documents_root)
            return

        known_files = {
            name.replace("\\", "/")
            for name in Document.objects.exclude(file="").values_list("file", flat=True)
        }
        orphans = [
            path
            for path in sorted(documents_root.rglob("*"))
            if path.is_file() and path.relative_to(media_root).as_posix() not in known_files
        ]

        for path in orphans:
            relative_path = path.relative_to(media_root).as_posix()
            if dry_run:
                self.stdout.write(f"Would delete {relative_path}")
            else:
                self.stdout.write(f"Deleted {relative_path}")
                path.unlink()

        count = len(orphans)
        if dry_run:
            self.stdout.write(f"Would delete {count} orphaned file(s).")
        else:
            self.stdout.write(f"Deleted {count} orphaned file(s).")
        logger.info("cleanup_orphan_media: %s orphaned file(s) under %s", count, documents_root)
