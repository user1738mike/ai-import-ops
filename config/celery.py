"""Celery application for background document processing.

The broker and result backend come from Django settings
(``CELERY_BROKER_URL`` / ``REDIS_URL``); tests set
``CELERY_TASK_ALWAYS_EAGER`` so queued work runs inline with no Redis.
"""

from __future__ import annotations

import os

from celery import Celery

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")

app = Celery("config")
app.config_from_object("django.conf:settings", namespace="CELERY")
app.autodiscover_tasks()
