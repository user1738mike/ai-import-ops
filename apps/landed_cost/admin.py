"""Admin views for persisted valuations and their lines."""

from django.contrib import admin

from apps.landed_cost.models import ClearingChargeLine, LandedCostValuation, ValuationLine


class ValuationLineInline(admin.TabularInline):
    model = ValuationLine
    extra = 0
    ordering = ("line_number",)
    readonly_fields = (
        "line_fob",
        "cif_share",
        "import_duty",
        "excise",
        "taxes_total",
    )


class ClearingChargeInline(admin.TabularInline):
    model = ClearingChargeLine
    extra = 0


@admin.register(LandedCostValuation)
class LandedCostValuationAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "shipment",
        "currency",
        "incoterm",
        "exchange_rate",
        "rate_date",
        "calculated_at",
    )
    list_filter = ("currency", "incoterm")
    search_fields = ("shipment__reference", "rate_source")
    inlines = (ValuationLineInline, ClearingChargeInline)
