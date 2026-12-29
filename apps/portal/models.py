"""The client portal: a token, the questions it carries, and what it tells agents.

A portal link is a capability, not an account: whoever holds the URL can see one
shipment's client-safe summary and add to it. So the token is the whole of the
authorisation, rotation is the only way to withdraw a leaked URL without
deleting history, and nothing here stores an importer password.
"""

from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class ClientPortalLink(models.Model):
    """One shareable, revocable capability over a single shipment file.

    Revoked rows are kept: the questions asked through them, and the fact that
    something was shared, are part of the shipment's history. A shipment has at
    most one *active* link, which is what makes "Share client link" honest — it
    either shows the link that works or offers to make one.
    """

    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="client_links",
    )
    token = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="created_client_links",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    last_viewed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at", "-pk")
        indexes = [models.Index(fields=("shipment", "-created_at"))]

    def __str__(self) -> str:
        state = "revoked" if self.revoked_at else "active"
        return f"{self.shipment_id} portal link ({state})"

    @property
    def is_active(self) -> bool:
        return self.revoked_at is None

    @classmethod
    def active_for(cls, shipment) -> ClientPortalLink | None:
        return cls.objects.filter(shipment=shipment, revoked_at__isnull=True).first()

    def revoke(self, *, at=None) -> None:
        self.revoked_at = at or timezone.now()
        self.save(update_fields=["revoked_at"])

    def mark_viewed(self, *, at=None) -> None:
        """Stamp the read, but not more than once a minute.

        The portal polls; without this throttle a page left open would write on
        every refresh and "last viewed" would only ever say "just now".
        """
        now = at or timezone.now()
        if self.last_viewed_at is not None:
            elapsed = (now - self.last_viewed_at).total_seconds()
            if elapsed < 60:
                return
        self.last_viewed_at = now
        self.save(update_fields=["last_viewed_at"])


class PortalQuestion(models.Model):
    """A message an importer sent from the portal, answered in the terminal."""

    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="portal_questions",
    )
    link = models.ForeignKey(
        ClientPortalLink,
        on_delete=models.CASCADE,
        related_name="questions",
    )
    body = models.TextField()
    asked_by_name = models.CharField(max_length=120, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    answered_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at", "-pk")

    def __str__(self) -> str:
        return f"question on {self.shipment_id}: {self.body[:40]}"


class AgentNotification(models.Model):
    """Something the client did that the agent has not seen yet.

    Scoped to the workspace that owns the shipment, because the clerk who
    answers is whoever is on shift for that agency, not one person.
    """

    class Kind(models.TextChoices):
        PORTAL_UPLOAD = "portal_upload", "Document uploaded from the portal"
        PORTAL_QUESTION = "portal_question", "Question from the portal"

    workspace = models.ForeignKey(
        "accounts.Workspace",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="agent_notifications",
    )
    shipment = models.ForeignKey(
        "shipments.Shipment",
        on_delete=models.CASCADE,
        related_name="agent_notifications",
    )
    kind = models.CharField(max_length=32, choices=Kind.choices)
    title = models.CharField(max_length=255)
    body = models.CharField(max_length=500, blank=True, default="")
    actor_label = models.CharField(max_length=120, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at", "-pk")
        indexes = [models.Index(fields=("workspace", "read_at"))]

    def __str__(self) -> str:
        return self.title

    @property
    def unread(self) -> bool:
        return self.read_at is None
