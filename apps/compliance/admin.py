"""Admin view of recorded discrepancy resolutions."""

from django.contrib import admin

from apps.compliance.models import (
    DiscrepancyResolution,
    DocumentConsistencyCheck,
    PatternFlag,
    PatternLibraryEntry,
)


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


@admin.register(PatternLibraryEntry)
class PatternLibraryEntryAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "importer_name",
        "supplier_name",
        "hs_code",
        "field_name",
        "document_type",
        "usually_correct_document_type",
        "sample_count",
        "disagreement_count",
        "confidence",
        "last_seen_at",
    )
    list_filter = ("field_name", "usually_correct_document_type")
    search_fields = ("importer_name", "supplier_name", "hs_code", "field_name")


@admin.register(PatternFlag)
class PatternFlagAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "shipment",
        "finding_key",
        "field_name",
        "correct_document_type",
        "recommended_document_type",
        "agreed",
        "flagged_by",
        "flagged_at",
    )
    list_filter = ("field_name", "agreed", "correct_document_type")
    search_fields = ("shipment__reference", "finding_key")


@admin.register(DocumentConsistencyCheck)
class DocumentConsistencyCheckAdmin(admin.ModelAdmin):
    list_display = ("id", "extraction_run", "check_type", "field_name", "passed")
    list_filter = ("check_type", "passed")
