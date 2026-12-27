"""Shipment reference generation.

References are human-facing and unique per shipment: ``SHP-<year>-<sequence>``.
The sequence is the highest existing number for that year plus one, so a
converted quote and an ingested packet can never collide.
"""

from __future__ import annotations

from django.utils import timezone

from apps.shipments.models import Shipment


def next_shipment_reference() -> str:
    """The next free ``SHP-YYYY-NNNN`` reference."""
    prefix = f"SHP-{timezone.now().year}-"
    sequences = [
        int(reference.removeprefix(prefix))
        for reference in Shipment.objects.filter(reference__startswith=prefix).values_list(
            "reference",
            flat=True,
        )
        if reference.removeprefix(prefix).isdigit()
    ]
    return f"{prefix}{(max(sequences) + 1) if sequences else 1:04d}"
