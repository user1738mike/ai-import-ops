import uuid

from django.conf import settings
from django.db import models


class Workspace(models.Model):
    """Tenant boundary for a broker or importer organization."""

    name = models.CharField(max_length=255)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_workspaces",
    )
    # The agency's own KRA PIN, printed in the terminal header and client packs.
    # Blank is a legitimate state: the header renders "PIN not set" rather than
    # inventing a value.
    kra_pin = models.CharField(max_length=16, blank=True, default="")
    plan_config = models.JSONField(null=True, blank=True, default=None)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name", "pk")

    def __str__(self) -> str:
        return self.name


class WorkspaceMembership(models.Model):
    """A user's role within one tenant workspace."""

    class Role(models.TextChoices):
        OWNER = "owner", "Owner"
        ADMIN = "admin", "Admin"
        MEMBER = "member", "Member"

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.PROTECT,
        related_name="memberships",
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="workspace_memberships",
    )
    role = models.CharField(max_length=16, choices=Role.choices, default=Role.MEMBER)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=("workspace", "user"),
                name="unique_workspace_membership",
            ),
        ]


class ImporterTier(models.TextChoices):
    """How much the importer's work is worth to the agency.

    Left blank when nobody has ranked the client: an unranked customer is not a
    tier-C customer, and the exception queue sorts and filters on the difference.
    """

    A = "A", "Tier A — key account"
    B = "B", "Tier B — regular"
    C = "C", "Tier C — occasional"


class ImporterClient(models.Model):
    """An importer represented by a freight-forwarder or broker workspace."""

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.PROTECT,
        related_name="importer_clients",
    )
    name = models.CharField(max_length=255)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=32, blank=True)
    tax_id = models.CharField(max_length=64, blank=True)
    address = models.TextField(blank=True)
    tier = models.CharField(max_length=1, choices=ImporterTier.choices, blank=True, default="")
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_importer_clients",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name", "pk")
        constraints = [
            models.UniqueConstraint(
                fields=("workspace", "name"),
                name="unique_importer_name_per_workspace",
            ),
        ]

    def __str__(self) -> str:
        return self.name


class UserProfile(models.Model):
    """Importer-specific profile fields linked to Django's configured user."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="profile",
    )
    company_name = models.CharField(max_length=255)
    phone = models.CharField(max_length=32, blank=True)
    default_workspace = models.ForeignKey(
        Workspace,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="default_for_profiles",
    )

    def __str__(self) -> str:
        return self.company_name


class InboxSettings(models.Model):
    """How one workspace receives documents by email.

    Two paths, deliberately unequal. The forwarding address is the default and
    needs no credential: it is a tokenised address the workspace can hand out,
    and anything arriving on it is low-trust until a clerk assigns it. Direct
    IMAP is opt-in, and its password is stored so the poller can use it — the
    deployment is expected to hold this database encrypted at rest.
    """

    class Mode(models.TextChoices):
        FORWARD = "forward", "Forwarding address"
        IMAP = "imap", "IMAP mailbox"

    class ImapSecurityMode(models.TextChoices):
        SSL = "ssl", "SSL/TLS"
        STARTTLS = "starttls", "STARTTLS"
        PLAIN = "plain", "Plain (no encryption)"

    workspace = models.OneToOneField(
        Workspace,
        on_delete=models.CASCADE,
        related_name="inbox_settings",
    )
    mode = models.CharField(max_length=16, choices=Mode.choices, default=Mode.FORWARD)
    # Rendered into the address as inbox+<token>@<domain>; the token is what
    # tells an unauthenticated webhook which workspace a message belongs to.
    forward_token = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    imap_host = models.CharField(max_length=255, blank=True, default="")
    imap_port = models.PositiveIntegerField(null=True, blank=True)
    imap_security_mode = models.CharField(
        max_length=16,
        choices=ImapSecurityMode.choices,
        default=ImapSecurityMode.SSL,
    )
    imap_username = models.CharField(max_length=255, blank=True, default="")
    imap_password = models.CharField(max_length=255, blank=True, default="")
    last_ingested_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name_plural = "inbox settings"

    def __str__(self) -> str:
        return f"Inbox settings for {self.workspace.name}"

    @property
    def forward_address(self) -> str:
        """The address a client forwards documents to, e.g. inbox+<uuid>@host."""
        from django.conf import settings

        domain = getattr(settings, "INBOX_FORWARD_DOMAIN", "inbox.ai-import-ops.co.ke")
        return f"inbox+{self.forward_token}@{domain}"

    @property
    def imap_configured(self) -> bool:
        return bool(self.imap_host and self.imap_username and self.imap_password)
