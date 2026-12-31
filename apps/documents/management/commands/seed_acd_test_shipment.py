"""Seed or remove the ACD test-fixture shipment."""

from __future__ import annotations

import json

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from apps.documents.services.acd_fixtures import (
    acd_seed_result,
    delete_acd_test_shipments,
    seed_acd_test_shipment,
)


class Command(BaseCommand):
    """Create a known-good or mismatched ACD shipment from checked-in fixtures."""

    help = "Seed the ACD good/mismatch test shipment, or delete test shipments with --delete."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--mismatch",
            action="store_true",
            help="Use acd_mismatch_pack instead of acd_test_pack.",
        )
        parser.add_argument(
            "--user",
            dest="user",
            default=None,
            help="Email (or username) of the shipment owner; defaults to the first superuser.",
        )
        parser.add_argument(
            "--delete",
            action="store_true",
            help="Delete TEST-ACD-GOOD / TEST-ACD-MISMATCH shipments and their files.",
        )

    def handle(self, *args, **options) -> None:
        if options["delete"]:
            deleted = delete_acd_test_shipments()
            for reference in deleted:
                self.stdout.write(f"Deleted {reference}")
            self.stdout.write(f"Deleted {len(deleted)} ACD test shipment(s).")
            return

        user_model = get_user_model()
        requested_user = options.get("user")
        if requested_user:
            user = (
                user_model.objects.filter(email__iexact=requested_user).order_by("pk").first()
                or user_model.objects.filter(username=requested_user).first()
            )
            if user is None:
                raise CommandError(f"No user found for --user={requested_user!r}.")
        else:
            user = user_model.objects.filter(is_superuser=True).order_by("pk").first()
            if user is None:
                raise CommandError("No superuser exists. Pass --user=<email> explicitly.")

        shipment, check_run = seed_acd_test_shipment(user, mismatch=bool(options["mismatch"]))
        result = acd_seed_result(shipment, check_run)
        self.stdout.write(f"Created {result['reference']} (shipment {result['id']})")
        self.stdout.write(f"Check passed: {result['passed']}")
        self.stdout.write(json.dumps(result, indent=2, sort_keys=True))
