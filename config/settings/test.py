"""Test settings: the full suite runs with no external services.

PostgreSQL, Redis, the debug toolbar, and a populated `.env` must not be
required to run `pytest` on a fresh clone. Production-shaped concerns
(PostgreSQL, JSON fields on Postgres) are exercised in deployment, not here.
"""

import tempfile
from pathlib import Path

from .base import *  # noqa: F403

DEBUG = False

ALLOWED_HOSTS = ["*"]

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": ":memory:",
    }
}

# Uploaded PDFs are written under a throwaway directory, never into the repo.
MEDIA_ROOT = Path(tempfile.mkdtemp(prefix="ai-import-ops-test-media-"))

PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"

# No broker runs in tests; anything queued must execute inline.
CELERY_TASK_ALWAYS_EAGER = True
