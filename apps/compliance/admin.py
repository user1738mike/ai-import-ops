"""Admin view of recorded discrepancy resolutions."""

from django.contrib import admin

from apps.compliance.models import DiscrepancyResolution


@admin.register(DiscrepancyResolution)
class DiscrepancyResolutionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "shipment",
        "field_name",
        "finding_code",
        "resolution_action",
        "accepted_document",
        "resolved_by",
        "resolved_at",
    )
    list_filter = ("resolution_action", "finding_code")
    search_fields = ("shipment__reference", "finding_key", "field_name")
    readonly_fields = (
        "shipment",
        "finding_key",
        "finding_code",
        "field_name",
        "documents",
        "resolution_action",
        "accepted_document",
        "reason",
        "resolved_by",
        "resolved_at",
        "created_at",
    )
