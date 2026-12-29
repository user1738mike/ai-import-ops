"""Background handling for inbox messages.

The webhook's job ends at durable storage; classification, matching and any
extraction a triage decision triggers happen here, on the worker. The
service function records failures on the message before re-raising, so a
failed task leaves a ``failed`` row a clerk can retry from the inbox screen
rather than a silent hole.
"""

from __future__ import annotations

from celery import shared_task


@shared_task
def process_inbox_message(message_id: int) -> str:
    from apps.inbox.models import InboxMessage
    from apps.inbox.services.ingest import process_inbox_message as process

    message = InboxMessage.objects.filter(pk=message_id).first()
    if message is None:
        return "missing"
    result = process(message)
    return result.status
