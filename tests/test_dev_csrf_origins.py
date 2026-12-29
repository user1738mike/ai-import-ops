"""Local-dev CSRF trusted origins (config/settings/dev.py).

Regression: signing in from a Vite dev server on http://localhost:5174
(the port Vite falls to when 5173 is taken) failed with Django's
"Origin checking failed - http://localhost:5174 does not match any
trusted origins" 403, because dev settings only trusted port 5173.
"""

import ast
from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.test import Client, override_settings
from django.urls import reverse

DEV_SETTINGS = Path(__file__).resolve().parent.parent / "config" / "settings" / "dev.py"

PASSWORD = "Onboarding-Strong-Password-748!"


def dev_local_frontend_origins() -> list[str]:
    """Read LOCAL_FRONTEND_ORIGINS from dev.py without executing it.

    Executing the settings module would mutate the shared INSTALLED_APPS
    list (it appends the debug toolbar), so parse the literal instead.
    """
    tree = ast.parse(DEV_SETTINGS.read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "LOCAL_FRONTEND_ORIGINS"
            for target in node.targets
        ):
            return list(ast.literal_eval(node.value))
    raise AssertionError("LOCAL_FRONTEND_ORIGINS not found in config/settings/dev.py")


def test_dev_settings_trust_localhost_vite_ports():
    origins = dev_local_frontend_origins()

    assert "http://localhost:5173" in origins
    assert "http://127.0.0.1:5173" in origins
    assert "http://localhost:5174" in origins
    assert "http://127.0.0.1:5174" in origins


@pytest.mark.django_db
def test_login_accepts_origin_on_alternate_vite_port():
    get_user_model().objects.create_user(username="clerk", password=PASSWORD)
    origins = dev_local_frontend_origins()

    with override_settings(
        CSRF_TRUSTED_ORIGINS=origins,
        CORS_ALLOWED_ORIGINS=origins,
    ):
        client = Client(enforce_csrf_checks=True)
        client.get(reverse("auth-csrf"))
        token = client.cookies["csrftoken"].value

        response = client.post(
            reverse("auth-login"),
            data={"username": "clerk", "password": PASSWORD},
            content_type="application/json",
            HTTP_ORIGIN="http://localhost:5174",
            HTTP_X_CSRFTOKEN=token,
        )

    assert response.status_code == 200, response.content


@pytest.mark.django_db
def test_login_still_rejects_untrusted_origin():
    get_user_model().objects.create_user(username="clerk", password=PASSWORD)
    origins = dev_local_frontend_origins()

    with override_settings(
        CSRF_TRUSTED_ORIGINS=origins,
        CORS_ALLOWED_ORIGINS=origins,
    ):
        client = Client(enforce_csrf_checks=True)
        client.get(reverse("auth-csrf"))
        token = client.cookies["csrftoken"].value

        response = client.post(
            reverse("auth-login"),
            data={"username": "clerk", "password": PASSWORD},
            content_type="application/json",
            HTTP_ORIGIN="http://localhost:9999",
            HTTP_X_CSRFTOKEN=token,
        )

    # The short 403 page (DEBUG=False here) carries no reason text; the
    # sibling test proves the trusted alternate port gets a 200 instead.
    assert response.status_code == 403
