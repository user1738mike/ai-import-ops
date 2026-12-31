"""Persistent shipment and compliance-check audit records."""

from django.conf import settings
from django.db import models
from django.utils import timezone


class ShipmentTransportMode(models.TextChoices):
    SEA = "sea", "Sea"
    AIR = "air", "Air"
    ROAD = "road", "Road"
    RAIL = "rail", "Rail"


class ClearanceStage(models.TextChoices):
    PACKET_RECEIVED = "packet_received", "Packet received"
    VERIFIED = "verified", "Verified"
    ENTRY_LODGED = "entry_lodged", "Entry lodged"
    DUTIES_PAID = "duties_paid", "Duties paid"
    CUSTOMS_RELEASE = "customs_release", "Customs release"
    GATE_OUT = "gate_out", "Gate out"


class Shipment(models.Model):
    """A customer shipment that groups its source documents and check runs."""

    reference = models.CharField(max_length=64, unique=True)
    importer_name = models.CharField(max_length=255)
    workspace = models.ForeignKey(
        "accounts.Workspace",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="shipments",
    )
    importer_client = models.ForeignKey(
        "accounts.ImporterClient",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="shipments",
    )
    bill_or_awb_number = models.CharField(max_length=128, blank=True)
    transport_mode = models.CharField(
        max_length=8,
        choices=ShipmentTransportMode.choices,
        blank=True,
        default="",
    )
    incoterm = models.CharField(max_length=3, blank=True)
    port_of_loading = models.CharField(max_length=5, blank=True)
    port_of_discharge = models.CharField(max_length=5, blank=True)
    ata_date = models.DateField(null=True, blank=True)
    free_days_allowed = models.PositiveSmallIntegerField(null=True, blank=True)
    daily_demurrage_rate = models.DecimalField(
        max_digits=18,
        decimal_places=2,
        null=True,
        blank=True,
    )
    clearance_stage = models.CharField(
        max_length=24,
        choices=ClearanceStage.choices,
        default=ClearanceStage.PACKET_RECEIVED,
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="shipments",
        null=True,
        blank=True,
    )
    # True when the inbox matched a packet to nothing and opened the file itself.
    # The register marks these "Auto-created: Needs Review" until the packet
    # moves past the verified stage, so a clerk never mistakes a machine's
    # draft for a confirmed file.
    created_from_inbox = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at", "-pk")

    def save(self, *args, **kwargs):
        if self.free_days_allowed is None:
            route_defaults = {
                (ShipmentTransportMode.SEA, "KEMBA"): 4,
                (ShipmentTransportMode.AIR, "KENBO"): 2,
            }
            default = route_defaults.get((self.transport_mode, self.port_of_discharge))
            if default is not None:
                self.free_days_allowed = default
                if kwargs.get("update_fields") is not None:
                    kwargs["update_fields"] = set(kwargs["update_fields"]) | {
                        "free_days_allowed",
                    }
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.reference


ShipmentFile = Shipment


class ClearanceEvent(models.Model):
    """Append-only record of a clearance stage reaching completion."""

    shipment = models.ForeignKey(
        Shipment,
        on_delete=models.CASCADE,
        related_name="clearance_events",
    )
    stage = models.CharField(max_length=24, choices=ClearanceStage.choices)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="clearance_events",
    )
    note = models.CharField(max_length=255, blank=True)
    occurred_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ("-occurred_at", "-pk")
        constraints = [
            models.UniqueConstraint(
                fields=("shipment", "stage"),
                name="unique_clearance_stage_event",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.shipment} · {self.stage}"


class PreflightStatus(models.TextChoices):
    """The verdict of a KRA submission pre-flight."""

    BLOCKED = "blocked", "Blocked"
    WARNED = "warned", "Warned"
    CLEAR = "clear", "Clear"


class PreflightRun(models.Model):
    """Immutable snapshot of one KRA submission pre-flight.

    The eight checks read a packet at a moment in time: a reviewer who confirms a
    field or a clerk who re-values the file afterwards has not changed what the
    last pre-flight saw. So the report is stored whole — the three finding arrays
    and the per-check ledger — rather than recomputed on read.
    """

    shipment = models.ForeignKey(
        Shipment,
        on_delete=models.CASCADE,
        related_name="preflight_runs",
    )
    overall_status = models.CharField(max_length=8, choices=PreflightStatus.choices)
    result = models.JSONField(default=dict)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="preflight_runs",
    )
    # The run's own timestamp. It is data (the report prints it), so it is not
    # auto_now_add: a fixture may need to place a run in the past.
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ("-created_at", "-pk")
        indexes = [models.Index(fields=("shipment", "-created_at"))]

    def __str__(self) -> str:
        return f"{self.shipment} preflight ({self.overall_status})"


class CheckRun(models.Model):
    """Immutable snapshot of a rules version, source documents, and its result."""

    shipment = models.ForeignKey(
        Shipment,
        on_delete=models.CASCADE,
        related_name="check_runs",
    )
    documents = models.ManyToManyField(
        "documents.Document",
        related_name="check_runs",
    )
    rules_version = models.CharField(max_length=32)
    # A run stays as the historical audit snapshot when one of its source
    # documents is deleted. It is marked stale rather than removed, and current
    # status helpers ignore it in favour of the next run against the packet as
    # it now stands.
    stale = models.BooleanField(default=False, db_index=True)
    document_set_hash = models.CharField(max_length=64, db_index=True)
    checked_at = models.DateTimeField(default=timezone.now)
    passed = models.BooleanField()
    extracted_values = models.JSONField(default=dict)
    result = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-checked_at", "-pk")

    def __str__(self) -> str:
        return f"{self.shipment} ({self.rules_version})"
