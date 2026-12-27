"""Append-only audit of cross-document discrepancy resolutions.

A discrepancy is produced by the deterministic checker and identified by a
stable ``finding_key`` (see :mod:`apps.compliance.discrepancies`). Nothing here
rewrites the check result: a resolution records that a reviewer accepted a
known conflict, and readiness is computed as "no finding left unresolved".
That keeps the immutable ``CheckRun`` snapshot truthful — the documents still
disagree — while still allowing an audited human decision to unblock lodgement.
"""

from django.conf import settings
from django.db import models
from django.utils import timezone


class ResolutionAction(models.TextChoices):
    """How a reviewer settled a cross-document conflict."""

    ACCEPT_SOURCE_A = "accept_source_a", "Accept source A"
    ACCEPT_SOURCE_B = "accept_source_b", "Accept source B"
    OVERRIDE = "override", "Override with reason"


class DiscrepancyResolution(models.Model):
    """One reviewer decision about one finding of one shipment check."""

    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="discrepancy_resolutions",
    )
    # sha1(code | field_name | sorted document types), stable across re-checks.
    finding_key = models.CharField(max_length=40, db_index=True)
    finding_code = models.CharField(max_length=32)
    field_name = models.CharField(max_length=128)
    documents = models.JSONField(default=list, blank=True)
    resolution_action = models.CharField(max_length=24, choices=ResolutionAction.choices)
    # The document type a reviewer accepted, for source-A / source-B decisions.
    accepted_document = models.CharField(max_length=32, blank=True)
    reason = models.TextField(blank=True)
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="discrepancy_resolutions",
    )
    resolved_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("resolved_at", "pk")
        indexes = [
            models.Index(fields=("shipment", "finding_key", "-resolved_at")),
        ]

    def __str__(self) -> str:
        return f"{self.shipment_id}:{self.finding_key} ({self.resolution_action})"
