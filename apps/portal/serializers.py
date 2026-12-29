"""HTTP shapes for portal links, portal submissions, and agent notifications."""

from __future__ import annotations

from rest_framework import serializers

from apps.documents.models import EXTRACTABLE_DOCUMENT_TYPE_CHOICES, Document
from apps.portal.models import AgentNotification, ClientPortalLink


class ClientPortalLinkSerializer(serializers.ModelSerializer):
    """What the agent's header needs: whether a link works, and which one."""

    is_active = serializers.BooleanField(read_only=True)
    portal_path = serializers.SerializerMethodField()

    class Meta:
        model = ClientPortalLink
        fields = (
            "id",
            "token",
            "portal_path",
            "is_active",
            "created_at",
            "revoked_at",
            "last_viewed_at",
        )
        read_only_fields = fields

    def get_portal_path(self, link: ClientPortalLink) -> str:
        # The client prefixes its own origin: the same link must work from a
        # laptop, a phone, and whatever host the agency is served from.
        return f"/portal/{link.token}"


class PortalUploadSerializer(serializers.Serializer):
    """One missing document, from someone who is not signed in.

    Deliberately narrower than the agent upload: the document type must be one
    the agent can extract, and it is a PDF — the same rules the terminal
    enforces, so the queue never receives something it cannot open.
    """

    document_type = serializers.ChoiceField(choices=EXTRACTABLE_DOCUMENT_TYPE_CHOICES)
    file = serializers.FileField()

    def validate_file(self, uploaded_file):
        if uploaded_file.size < 1:
            raise serializers.ValidationError("The PDF file is empty.")
        if not uploaded_file.name.lower().endswith(".pdf"):
            raise serializers.ValidationError("PDF only files are accepted.")
        if uploaded_file.size > 20 * 1024 * 1024:
            raise serializers.ValidationError("The file is larger than 20 MB.")
        return uploaded_file


class PortalQuestionSerializer(serializers.Serializer):
    """A question typed by the importer, with an optional name to sign it."""

    body = serializers.CharField(max_length=2000, trim_whitespace=True)
    asked_by_name = serializers.CharField(
        max_length=120,
        required=False,
        allow_blank=True,
        default="",
        trim_whitespace=True,
    )


class PortalDocumentSerializer(serializers.ModelSerializer):
    """What the importer gets back after an upload: their file, nothing else."""

    label = serializers.CharField(source="get_document_type_display", read_only=True)
    filename = serializers.CharField(source="original_filename", read_only=True)

    class Meta:
        model = Document
        fields = ("id", "document_type", "label", "filename", "uploaded_at")
        read_only_fields = fields


class AgentNotificationSerializer(serializers.ModelSerializer):
    """One client action, as the terminal's header lists it."""

    shipment_reference = serializers.CharField(
        source="shipment.reference",
        read_only=True,
    )
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    unread = serializers.BooleanField(read_only=True)

    class Meta:
        model = AgentNotification
        fields = (
            "id",
            "shipment_id",
            "shipment_reference",
            "kind",
            "kind_label",
            "title",
            "body",
            "actor_label",
            "created_at",
            "read_at",
            "unread",
        )
        read_only_fields = fields
