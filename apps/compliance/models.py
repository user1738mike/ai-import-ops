"""Append-only audit of cross-document discrepancy resolutions.

A discrepancy is produced by the deterministic checker and identified by a
stable ``finding_key`` (see :mod:`apps.compliance.discrepancies`). Nothing here
rewrites the check result: a resolution records that a reviewer accepted a
known conflict, and readiness is computed as "no finding left unresolved".
That keeps the immutable ``CheckRun`` snapshot truthful — the documents still
disagree — while still allowing an audited human decision to unblock lodgement.
"""

from decimal import Decimal

from django.conf import settings
from django.db import models
from django.utils import timezone


class ResolutionAction(models.TextChoices):
    """How a reviewer settled a cross-document conflict."""

    ACCEPT_SOURCE_A = "accept_source_a", "Accept source A"
    ACCEPT_SOURCE_B = "accept_source_b", "Accept source B"
    # A distinct action, so the audit can answer "how often was the copilot
    # followed?" without parsing reasons.
    ACCEPT_RECOMMENDED = "accept_recommended", "Accept copilot recommendation"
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


class ConsistencyCheckType(models.TextChoices):
    """What kind of internal check a document was put through."""

    ARITHMETIC = "arithmetic", "Arithmetic"
    PLAUSIBILITY = "plausibility", "Plausibility"


class DocumentConsistencyCheck(models.Model):
    """One internal check of one extracted document.

    Cross-document findings say the packet disagrees with itself; these say a
    *single* document disagrees with itself (quantity x price not matching the
    total) or with the world (a weight of zero, a currency that does not exist).
    The copilot uses them to tell a clerk which side of a conflict is the weaker
    witness — and, unlike the conflict itself, they never depend on the other
    documents, so they survive a missing page.
    """

    extraction_run = models.ForeignKey(
        "documents.ExtractionRun",
        on_delete=models.CASCADE,
        related_name="consistency_checks",
    )
    check_type = models.CharField(max_length=16, choices=ConsistencyCheckType.choices)
    passed = models.BooleanField()
    message = models.CharField(max_length=255)
    field_name = models.CharField(max_length=128, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("check_type", "field_name", "pk")
        constraints = [
            models.UniqueConstraint(
                fields=("extraction_run", "check_type", "field_name"),
                name="unique_consistency_check_per_run",
            )
        ]

    def __str__(self) -> str:
        state = "pass" if self.passed else "fail"
        return f"{self.extraction_run_id}:{self.check_type}:{self.field_name} ({state})"


class PatternLibraryEntry(models.Model):
    """A pair of documents, in a context, where one keeps being right.

    ``document_type`` is the side that was overruled and
    ``usually_correct_document_type`` the side a clerk kept, for one field in one
    context (importer, supplier, HS code). Numbers are never invented here: the
    confidence is a smoothed share of the decisions recorded for the row, so a
    row seen twice cannot outrank one seen twenty times.
    """

    importer_name = models.CharField(max_length=255, blank=True)
    supplier_name = models.CharField(max_length=255, blank=True)
    hs_code = models.CharField(max_length=16, blank=True)
    document_type = models.CharField(max_length=32)
    field_name = models.CharField(max_length=128)
    usually_correct_document_type = models.CharField(max_length=32)
    sample_count = models.PositiveIntegerField(default=0)
    # Times a clerk overruled this row; it lowers the confidence instead of
    # deleting the history.
    disagreement_count = models.PositiveIntegerField(default=0)
    confidence = models.DecimalField(max_digits=5, decimal_places=4, default=Decimal("0"))
    last_seen_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-sample_count", "-last_seen_at", "pk")
        constraints = [
            models.UniqueConstraint(
                fields=(
                    "importer_name",
                    "supplier_name",
                    "hs_code",
                    "field_name",
                    "document_type",
                    "usually_correct_document_type",
                ),
                name="unique_pattern_library_entry",
            )
        ]
        verbose_name_plural = "pattern library entries"

    def __str__(self) -> str:
        return (
            f"{self.field_name}: {self.document_type} -> {self.usually_correct_document_type} "
            f"({self.sample_count})"
        )

    @staticmethod
    def smoothed_confidence(sample_count: int, disagreement_count: int = 0) -> Decimal:
        """A share of decisions that cannot reach 1.0 on a handful of samples."""
        support = max(sample_count, 0)
        against = max(disagreement_count, 0)
        return (Decimal(support) / Decimal(support + against + 2)).quantize(Decimal("0.0001"))


class PatternFlag(models.Model):
    """A clerk's written disagreement with what the copilot suggested.

    Append-only: it is the evidence behind a pattern row, so it is never edited.
    ``agreed`` records the interesting case where a clerk flagged the pattern the
    copilot already believed.
    """

    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="pattern_flags",
    )
    finding_key = models.CharField(max_length=40, db_index=True)
    field_name = models.CharField(max_length=128)
    documents = models.JSONField(default=list, blank=True)
    correct_document_type = models.CharField(max_length=32)
    recommended_document_type = models.CharField(max_length=32, blank=True)
    agreed = models.BooleanField(default=False)
    note = models.TextField(blank=True)
    pattern_entry = models.ForeignKey(
        PatternLibraryEntry,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="flags",
    )
    flagged_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="pattern_flags",
    )
    flagged_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("flagged_at", "pk")
        indexes = [models.Index(fields=("shipment", "finding_key", "-flagged_at"))]

    def __str__(self) -> str:
        return f"{self.shipment_id}:{self.finding_key} -> {self.correct_document_type}"
