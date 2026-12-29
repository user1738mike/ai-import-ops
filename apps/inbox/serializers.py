"""Serializers for the inbox list, its attachments, and the webhook reply."""

from __future__ import annotations

from rest_framework import serializers

from apps.documents.taxonomy import DOCUMENT_TYPE_LABELS
from apps.inbox.models import InboxAttachment, InboxMessage
from apps.inbox.services.ingest import (
    candidate_matches_for_message,
    extracted_metadata_for_message,
    suggest_for_message,
)


class InboxAttachmentSerializer(serializers.ModelSerializer):
    """One PDF and the verdict on it, in the shape the screen needs."""

    document_type = serializers.CharField(allow_blank=True)
    document_type_label = serializers.SerializerMethodField()
    classification_confidence = serializers.FloatField(allow_null=True, read_only=True)
    preview_url = serializers.SerializerMethodField()
    reclassified_by = serializers.SerializerMethodField()
    extraction_evidence = serializers.SerializerMethodField()

    class Meta:
        model = InboxAttachment
        fields = (
            "id",
            "filename",
            "file_size",
            "content_type",
            "file_hash",
            "document_type",
            "document_type_label",
            "classification_confidence",
            "processing_status",
            "processing_error",
            "reclassified_by",
            "reclassified_at",
            "extraction_run",
            "extraction_evidence",
            "preview_url",
            "created_at",
        )
        read_only_fields = fields

    def get_document_type_label(self, attachment: InboxAttachment) -> str:
        if not attachment.document_type:
            return "Unclassified"
        return DOCUMENT_TYPE_LABELS.get(attachment.document_type, attachment.document_type)

    def get_preview_url(self, attachment: InboxAttachment) -> str:
        return f"/api/inbox/attachments/{attachment.pk}/file/"

    def get_reclassified_by(self, attachment: InboxAttachment) -> str | None:
        if attachment.reclassified_by_id is None:
            return None
        return attachment.reclassified_by.get_username()

    def get_extraction_evidence(self, attachment: InboxAttachment) -> list[dict]:
        """Page/snippet evidence from the filed extraction, when there is one.

        Bounding boxes are passed through only when the run recorded them;
        nothing here invents coordinates the extractor never produced.
        """
        run = attachment.extraction_run
        if run is None:
            return []
        evidence: list[dict] = []
        for field_name, entry in (run.fields or {}).items():
            if not isinstance(entry, dict):
                continue
            value = entry.get("value")
            if value in (None, ""):
                continue
            item: dict = {
                "field_name": field_name,
                "value": value,
                "confidence": entry.get("confidence"),
                "page_number": entry.get("page_number"),
                "source_snippet": entry.get("source_snippet"),
            }
            if entry.get("bounding_box") is not None:
                item["bounding_box"] = entry["bounding_box"]
            evidence.append(item)
        return evidence


class SuggestedMatchSerializer(serializers.Serializer):
    """A shipment the inbox believes owns these documents."""

    shipment_id = serializers.IntegerField()
    reference = serializers.CharField()
    importer_name = serializers.CharField()
    confidence = serializers.FloatField()
    reason = serializers.CharField()
    basis = serializers.CharField()
    label = serializers.CharField()
    supporting_identifiers = serializers.ListField(child=serializers.CharField(), required=False)
    conflicting_identifiers = serializers.ListField(child=serializers.CharField(), required=False)


class InboxMessageSerializer(serializers.ModelSerializer):
    attachments = InboxAttachmentSerializer(many=True, read_only=True)
    suggested_match = serializers.SerializerMethodField()
    candidate_matches = serializers.SerializerMethodField()
    extracted_metadata = serializers.SerializerMethodField()

    class Meta:
        model = InboxMessage
        fields = (
            "id",
            "source",
            "from_email",
            "subject",
            "received_at",
            "attachment_count",
            "status",
            "processing_status",
            "processing_error",
            "processed_at",
            "matched_shipment",
            "suggested_match",
            "candidate_matches",
            "extracted_metadata",
            "attachments",
            "created_at",
        )
        read_only_fields = fields

    def _candidates(self, message: InboxMessage) -> list:
        # Computed per request rather than stored: a shipment renamed or a
        # document filed since the mail arrived changes the answer, and a stale
        # stored suggestion is worse than a small query. Cached on the instance
        # so the suggested match and the candidate list share one computation.
        cached = getattr(message, "_inbox_candidate_cache", None)
        if cached is None:
            cached = candidate_matches_for_message(message)
            message._inbox_candidate_cache = cached  # type: ignore[attr-defined]
        return cached

    @staticmethod
    def _candidate_payload(candidate) -> dict:
        return SuggestedMatchSerializer(
            {
                "shipment_id": candidate.shipment.pk,
                "reference": candidate.shipment.reference,
                "importer_name": candidate.shipment.importer_name,
                "confidence": candidate.confidence,
                "reason": candidate.reason,
                "basis": candidate.basis,
                "label": candidate.label,
                "supporting_identifiers": list(candidate.supporting_identifiers),
                "conflicting_identifiers": list(candidate.conflicting_identifiers),
            }
        ).data

    def get_suggested_match(self, message: InboxMessage) -> dict | None:
        if message.status == "dismissed":
            return None
        candidates = self._candidates(message)
        if not candidates:
            # Fall back through the single-suggestion helper for callers that
            # construct messages outside the candidate cache's assumptions.
            candidate = suggest_for_message(message)
            return self._candidate_payload(candidate) if candidate else None
        return self._candidate_payload(candidates[0])

    def get_candidate_matches(self, message: InboxMessage) -> list[dict]:
        if message.status == "dismissed":
            return []
        return [self._candidate_payload(candidate) for candidate in self._candidates(message)]

    def get_extracted_metadata(self, message: InboxMessage) -> dict:
        return extracted_metadata_for_message(message)


class InboxListSerializer(serializers.Serializer):
    """The list screen's payload: the queue and the badge count together."""

    results = InboxMessageSerializer(many=True)
    counts = serializers.DictField(child=serializers.JSONField())


class ShipmentFromInboxSerializer(serializers.Serializer):
    """Optional overrides when a clerk turns a message into a shipment."""

    attachment_ids = serializers.ListField(
        child=serializers.IntegerField(), required=False, allow_empty=True
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=64)
    importer_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    bill_or_awb_number = serializers.CharField(required=False, allow_blank=True, max_length=128)
    port_of_loading = serializers.CharField(required=False, allow_blank=True, max_length=5)
    port_of_discharge = serializers.CharField(required=False, allow_blank=True, max_length=5)
    ata_date = serializers.DateField(required=False, allow_null=True)


class AttachToShipmentSerializer(serializers.Serializer):
    shipment_id = serializers.IntegerField()
    attachment_ids = serializers.ListField(
        child=serializers.IntegerField(), required=False, allow_empty=True
    )


class ReclassifySerializer(serializers.Serializer):
    document_type = serializers.CharField(max_length=32)
