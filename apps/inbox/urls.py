"""Inbox API routes.

Order matters: the word routes come before the `<int:message_id>/` catch so
"forward/" and "attachments/" are never read as a message id.
"""

from django.urls import path

from apps.inbox.views import (
    InboxActivityView,
    InboxAttachmentFileView,
    InboxAttachView,
    InboxCreateShipmentView,
    InboxDismissView,
    InboxForwardView,
    InboxGroupsView,
    InboxListView,
    InboxReclassifyView,
    InboxRetryView,
)

urlpatterns = [
    path("", InboxListView.as_view(), name="inbox-list"),
    path("groups/", InboxGroupsView.as_view(), name="inbox-groups"),
    path("activity/", InboxActivityView.as_view(), name="inbox-activity"),
    path("forward/", InboxForwardView.as_view(), name="inbox-forward"),
    path(
        "attachments/<int:attachment_id>/reclassify/",
        InboxReclassifyView.as_view(),
        name="inbox-attachment-reclassify",
    ),
    path(
        "attachments/<int:attachment_id>/file/",
        InboxAttachmentFileView.as_view(),
        name="inbox-attachment-file",
    ),
    path(
        "<int:message_id>/create-shipment/",
        InboxCreateShipmentView.as_view(),
        name="inbox-create-shipment",
    ),
    path(
        "<int:message_id>/attach/",
        InboxAttachView.as_view(),
        name="inbox-attach",
    ),
    path(
        "<int:message_id>/retry/",
        InboxRetryView.as_view(),
        name="inbox-message-retry",
    ),
    path(
        "<int:message_id>/",
        InboxDismissView.as_view(),
        name="inbox-message-dismiss",
    ),
]
