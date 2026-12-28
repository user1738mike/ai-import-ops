"""Serializers for the inbox list, its attachments, and the webhook reply."""

from __future__ import annotations

from rest_framework import serializers

from apps.documents.taxonomy import DOCUMENT_TYPE_LABELS
from apps.inbox.models import InboxAttachment, InboxMessage
from apps.inbox.services.ingest import suggest_for_message


class InboxAttachmentSerializer(serializers.ModelSerializer):
    """One PDF and the verdict on it, in the shape the screen needs."""

    document_type = serializers.CharField(allow_blank=True)
    document_type_label = serializers.SerializerMethodField()
    classification_confidence = serializers.FloatField(allow_null=True, read_only=True)
    preview_url = serializers.SerializerMethodField()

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


class SuggestedMatchSerializer(serializers.Serializer):
    """A shipment the inbox believes owns these documents."""

    shipment_id = serializers.IntegerField()
    reference = serializers.CharField()
    importer_name = serializers.CharField()
    confidence = serializers.FloatField()
    reason = serializers.CharField()
    basis = serializers.CharField()
    label = serializers.CharField()


class InboxMessageSerializer(serializers.ModelSerializer):
    attachments = InboxAttachmentSerializer(many=True, read_only=True)
    suggested_match = serializers.SerializerMethodField()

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
            "matched_shipment",
            "suggested_match",
            "attachments",
            "created_at",
        )
        read_only_fields = fields

    def get_suggested_match(self, message: InboxMessage) -> dict | None:
        # Computed per request rather than stored: a shipment renamed or a
        # document filed since the mail arrived changes the answer, and a stale
        # stored suggestion is worse than a small query.
        if message.status == "dismissed":
            return None
        candidate = suggest_for_message(message)
        if candidate is None:
            return None
        return SuggestedMatchSerializer(
            {
                "shipment_id": candidate.shipment.pk,
                "reference": candidate.shipment.reference,
                "importer_name": candidate.shipment.importer_name,
                "confidence": candidate.confidence,
                "reason": candidate.reason,
                "basis": candidate.basis,
                "label": candidate.label,
            }
        ).data


class InboxListSerializer(serializers.Serializer):
    """The list screen's payload: the queue and the badge count together."""

    results = InboxMessageSerializer(many=True)
    counts = serializers.DictField(child=serializers.IntegerField())


class ShipmentFromInboxSerializer(serializers.Serializer):
    """Optional overrides when a clerk turns a message into a shipment."""

    attachment_ids = serializers.ListField(
        child=serializers.IntegerField(), required=False, allow_empty=True
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=64)
    importer_name = serializers.CharField(required=False, allow_blank=True, max_length=255)


class AttachToShipmentSerializer(serializers.Serializer):
    shipment_id = serializers.IntegerField()
    attachment_ids = serializers.ListField(
        child=serializers.IntegerField(), required=False, allow_empty=True
    )


class ReclassifySerializer(serializers.Serializer):
    document_type = serializers.CharField(max_length=32)
