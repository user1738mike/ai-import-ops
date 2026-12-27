"""Persisted valuations: shipment landed-cost runs and pre-shipment quotes.

One model family covers both, because they are the same computation:

* a **shipment valuation** has ``shipment`` set and is the single authoritative
  costing for that shipment (``OneToOneField``);
* a **quote** has ``shipment`` null and represents a pre-shipment simulation
  that may later be converted into a real shipment.

Line items, rates, and clearing charges are stored as entered, and the
computed totals are stored as a JSON snapshot so an audit can see exactly what
was calculated, at which exchange rate, on which date.
"""

from __future__ import annotations

from django.conf import settings
from django.db import models


class LandedCostValuation(models.Model):
    """One deterministic landed-cost computation for a shipment or a quote."""

    shipment = models.OneToOneField(
        "shipments.Shipment",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="landed_cost_valuation",
    )
    converted_shipment = models.OneToOneField(
        "shipments.Shipment",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="converted_from_quote",
    )
    workspace = models.ForeignKey(
        "accounts.Workspace",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="landed_cost_valuations",
    )
    currency = models.CharField(max_length=3)
    incoterm = models.CharField(max_length=3, blank=True, default="")
    freight = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    insurance = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    # No default on purpose: duties in KES require an explicit CBK/KRA rate.
    exchange_rate = models.DecimalField(
        max_digits=18,
        decimal_places=6,
        null=True,
        blank=True,
    )
    rate_source = models.CharField(max_length=120, blank=True, default="")
    rate_date = models.DateField(null=True, blank=True)
    totals = models.JSONField(default=dict, blank=True)
    calculated_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="landed_cost_valuations",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at", "-pk")

    def __str__(self) -> str:
        target = f"shipment {self.shipment_id}" if self.shipment_id else "quote"
        return f"{target} ({self.currency})"


class ValuationLine(models.Model):
    """One tariff line with the rates used and the amounts computed from them."""

    valuation = models.ForeignKey(
        LandedCostValuation,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    line_number = models.PositiveIntegerField()
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit = models.CharField(max_length=16, blank=True, default="")
    unit_price = models.DecimalField(max_digits=16, decimal_places=4)
    hs_code = models.CharField(max_length=10)
    hs_description = models.CharField(max_length=255, blank=True, default="")
    duty_rate = models.DecimalField(max_digits=5, decimal_places=4)
    excise_rate = models.DecimalField(max_digits=5, decimal_places=4)
    line_fob = models.DecimalField(max_digits=18, decimal_places=2)
    cif_share = models.DecimalField(max_digits=18, decimal_places=2)
    import_duty = models.DecimalField(max_digits=18, decimal_places=2)
    excise = models.DecimalField(max_digits=18, decimal_places=2)
    taxes_total = models.DecimalField(max_digits=18, decimal_places=2)

    class Meta:
        ordering = ("line_number", "pk")

    def __str__(self) -> str:
        return f"{self.line_number}: {self.description} (HS {self.hs_code})"


class ClearingChargeLine(models.Model):
    """A user-entered clearing or disbursement charge. The engine never adds one."""

    valuation = models.ForeignKey(
        LandedCostValuation,
        on_delete=models.CASCADE,
        related_name="clearing_charges",
    )
    description = models.CharField(max_length=255)
    currency = models.CharField(max_length=3)
    amount = models.DecimalField(max_digits=18, decimal_places=2)

    class Meta:
        ordering = ("pk",)

    def __str__(self) -> str:
        return f"{self.description} ({self.currency} {self.amount})"
