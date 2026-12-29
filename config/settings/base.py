"""Base settings shared by every environment. Sourced by dev.py and prod.py."""

from pathlib import Path

import environ

BASE_DIR = Path(__file__).resolve().parent.parent.parent

env = environ.Env(
    DEBUG=(bool, False),
    ALLOWED_HOSTS=(list, []),
)
environ.Env.read_env(BASE_DIR / ".env")

SECRET_KEY = env("SECRET_KEY", default="insecure-dev-only-secret-key")
DEBUG = env("DEBUG")
ALLOWED_HOSTS = env("ALLOWED_HOSTS")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "drf_spectacular",
    "corsheaders",
    "apps.accounts",
    "apps.shipments",
    "apps.documents",
    "apps.compliance",
    "apps.landed_cost",
    "apps.core",
    "apps.billing",
    "apps.inbox",
    "apps.portal",
]

REST_FRAMEWORK = {
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "AI Import Operations Department API",
    "DESCRIPTION": ("ACD document consistency check and landed cost API for Kenyan importers."),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
}

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

# The domain the inbox forwarding addresses are issued on: inbox+<token>@<domain>.
INBOX_FORWARD_DOMAIN = env("INBOX_FORWARD_DOMAIN", default="inbox.ai-import-ops.co.ke").strip()

FRONTEND_ORIGIN = env("FRONTEND_ORIGIN", default="").strip()
CORS_ALLOW_CREDENTIALS = True
CORS_ALLOWED_ORIGINS = [FRONTEND_ORIGIN] if FRONTEND_ORIGIN else []
CORS_ALLOWED_HEADERS = [
    "accept",
    "accept-encoding",
    "authorization",
    "content-type",
    "dnt",
    "origin",
    "user-agent",
    "x-csrftoken",
    "x-requested-with",
]
CSRF_TRUSTED_ORIGINS = [FRONTEND_ORIGIN] if FRONTEND_ORIGIN else []

LOGIN_URL = "accounts:login"
LOGIN_REDIRECT_URL = "ui:shipment_list"
LOGOUT_REDIRECT_URL = "accounts:login"

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
                "apps.accounts.context_processors.workspace_context",
                "apps.shipments.context_processors.shipment_dashboard_context",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

DATABASES = {
    "default": env.db(
        "DATABASE_URL",
        default="postgres://aiops:aiops@localhost:5432/ai_import_ops",
    ),
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "Africa/Nairobi"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATICFILES_DIRS = [BASE_DIR / "static"]
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "media/"
MEDIA_ROOT = BASE_DIR / "media"

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- AI provider configuration -------------------------------------------
# AI_PROVIDER: which client apps.documents builds. "anthropic" uses
# AI_API_KEY, "cloudflare" uses the CLOUDFLARE_* values below, and an empty
# value keeps document processing on the deterministic regex extractor.
# Credentials are read as empty strings so a missing key never breaks
# startup: apps.core.ai_client refuses to build a client it cannot configure,
# and the extractor falls back for that document.
AI_PROVIDER = env("AI_PROVIDER", default="")
AI_API_KEY = env("AI_API_KEY", default="")
AI_MODEL = env("AI_MODEL", default="")
AI_FALLBACK_MODE = env("AI_FALLBACK_MODE", default="deterministic")

# Cloudflare Workers AI, reached through its OpenAI-compatible endpoint at
# https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1 (see
# apps/core/ai_client.py). The default model is the reasoner, because
# extraction demands strict JSON with a citation per field; the lighter
# fallback is @cf/meta/llama-3.1-8b-instruct.
CLOUDFLARE_ACCOUNT_ID = env("CLOUDFLARE_ACCOUNT_ID", default="")
CLOUDFLARE_API_TOKEN = env("CLOUDFLARE_API_TOKEN", default="")
CLOUDFLARE_AI_MODEL = env("CLOUDFLARE_AI_MODEL", default="@cf/openai/gpt-oss-120b")

# --- Background tasks / cache --------------------------------------------
# TODO: wire a Celery app (apps.core) to CELERY_BROKER_URL.
CELERY_BROKER_URL = env("CELERY_BROKER_URL", default="redis://localhost:6379/1")
REDIS_URL = env("REDIS_URL", default="redis://localhost:6379/0")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "standard": {"format": "%(asctime)s %(levelname)s %(name)s %(message)s"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "standard"},
    },
    "root": {"handlers": ["console"], "level": "INFO"},
}
