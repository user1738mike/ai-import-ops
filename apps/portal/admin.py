"""Portal records, visible to the agency in Django admin."""

from django.contrib import admin

from apps.portal.models import AgentNotification, ClientPortalLink, PortalQuestion


@admin.register(ClientPortalLink)
class ClientPortalLinkAdmin(admin.ModelAdmin):
    list_display = ("shipment", "token", "created_at", "last_viewed_at", "revoked_at")
    list_filter = ("revoked_at",)
    search_fields = ("shipment__reference", "token")


@admin.register(PortalQuestion)
class PortalQuestionAdmin(admin.ModelAdmin):
    list_display = ("shipment", "asked_by_name", "created_at", "answered_at")
    search_fields = ("shipment__reference", "body")


@admin.register(AgentNotification)
class AgentNotificationAdmin(admin.ModelAdmin):
    list_display = ("shipment", "kind", "title", "created_at", "read_at")
    list_filter = ("kind", "read_at")
    search_fields = ("shipment__reference", "title", "body")
