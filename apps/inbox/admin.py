from django.contrib import admin

from apps.inbox.models import InboxAttachment, InboxMessage


class InboxAttachmentInline(admin.TabularInline):
    model = InboxAttachment
    extra = 0
    readonly_fields = ("file_hash", "classification_confidence", "extraction_run")


@admin.register(InboxMessage)
class InboxMessageAdmin(admin.ModelAdmin):
    list_display = ("subject", "from_email", "source", "status", "workspace", "received_at")
    list_filter = ("source", "status")
    search_fields = ("subject", "from_email", "message_id")
    inlines = (InboxAttachmentInline,)


@admin.register(InboxAttachment)
class InboxAttachmentAdmin(admin.ModelAdmin):
    list_display = ("filename", "document_type", "classification_confidence", "inbox_message")
    list_filter = ("document_type",)
    search_fields = ("filename", "file_hash")
