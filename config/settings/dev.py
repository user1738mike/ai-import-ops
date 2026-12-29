"""Development settings."""

import os

from .base import *  # noqa: F403

DEBUG = True

# A local checkout must run without a database server. When DATABASE_URL is
# absent — from the environment and from .env — development falls back to a
# file-backed SQLite database in the repository root (`db.sqlite3`, git-ignored),
# so `manage.py migrate` works on a fresh clone and the data survives a restart
# of the dev server. Docker/Postgres is still one variable away: set
# DATABASE_URL and this block stands down.
if not os.environ.get("DATABASE_URL"):
    DATABASES["default"] = {  # noqa: F405
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": BASE_DIR / "db.sqlite3",  # noqa: F405
    }

ALLOWED_HOSTS = ["*"]

# The Vite development server proxies API requests to Django, but the browser
# still sends the frontend origin on CSRF-protected writes such as sign-in.
# Trust the supported local Vite hostnames in development, on the default
# port and on the next one: Vite is often run as `--port 5174` when 5173 is
# already taken, and Django's CSRF origin check has no wildcard-port form,
# so an unlisted port fails sign-in with a 403. These are exact localhost
# origins in development settings only; production trusts FRONTEND_ORIGIN.
LOCAL_FRONTEND_ORIGINS = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:5174",
    "http://localhost:5174",
]
CORS_ALLOWED_ORIGINS = list(
    dict.fromkeys([*CORS_ALLOWED_ORIGINS, *LOCAL_FRONTEND_ORIGINS])
)  # noqa: F405
CSRF_TRUSTED_ORIGINS = list(
    dict.fromkeys([*CSRF_TRUSTED_ORIGINS, *LOCAL_FRONTEND_ORIGINS])
)  # noqa: F405

INSTALLED_APPS += [  # noqa: F405 (star import from base)
    "debug_toolbar",
]

MIDDLEWARE.insert(0, "debug_toolbar.middleware.DebugToolbarMiddleware")  # noqa: F405

INTERNAL_IPS = ["127.0.0.1", "10.0.2.2"]
