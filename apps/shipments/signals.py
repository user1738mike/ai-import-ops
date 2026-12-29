"""Timeline defaults: a new packet has exactly one recorded milestone."""

from __future__ import annotations

from django.db.models.signals import post_save
from django.dispatch import receiver
from django.utils import timezone

from apps.shipments.models import ClearanceEvent, ClearanceStage, Shipment


@receiver(post_save, sender=Shipment, dispatch_uid="shipments.record_packet_received")
def record_packet_received(sender, instance: Shipment, created: bool, **kwargs) -> None:
    """Stamp *packet received* once, so the chain starts with a real timestamp."""
    if not created:
        return
    ClearanceEvent.objects.get_or_create(
        shipment=instance,
        stage=ClearanceStage.PACKET_RECEIVED,
        defaults={
            "actor": getattr(instance, "created_by", None),
            "occurred_at": instance.created_at or timezone.now(),
            "note": (
                "Created from the inbox and awaiting review."
                if getattr(instance, "created_from_inbox", False)
                else "Packet filed."
            ),
        },
    )
