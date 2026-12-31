"""Django serves the built frontend when collectstatic has copied it."""

from __future__ import annotations

import pytest
from django.test import Client, override_settings
from django.urls import reverse


@pytest.fixture
def frontend_static_root(tmp_path):
    static_root = tmp_path / "staticfiles"
    assets = static_root / "assets"
    assets.mkdir(parents=True)
    (static_root / "index.html").write_text(
        '<script type="module" src="/assets/index-test123.js"></script>\n',
        encoding="utf-8",
    )
    (assets / "index-test123.js").write_text("window.__frontendBuild = true;\n", encoding="utf-8")
    return static_root


@pytest.mark.django_db
def test_root_serves_built_frontend_index(frontend_static_root, tmp_path):
    client = Client()
    with override_settings(STATIC_ROOT=frontend_static_root, BASE_DIR=tmp_path):
        response = client.get("/")

    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/html")
    assert b"/assets/index-test123.js" in b"".join(response.streaming_content)


@pytest.mark.django_db
def test_frontend_asset_is_served_from_static_root(frontend_static_root, tmp_path):
    client = Client()
    with override_settings(STATIC_ROOT=frontend_static_root, BASE_DIR=tmp_path):
        response = client.get("/assets/index-test123.js")

    assert response.status_code == 200
    assert b"__frontendBuild" in b"".join(response.streaming_content)


@pytest.mark.django_db
def test_spa_deep_link_serves_frontend_index(frontend_static_root, tmp_path):
    client = Client()
    with override_settings(STATIC_ROOT=frontend_static_root, BASE_DIR=tmp_path):
        response = client.get("/shipments/7/verify")

    assert response.status_code == 200
    assert b"/assets/index-test123.js" in b"".join(response.streaming_content)


@pytest.mark.django_db
def test_root_redirects_to_template_list_without_a_frontend_build(tmp_path):
    client = Client()
    empty_static_root = tmp_path / "staticfiles"
    empty_static_root.mkdir()
    with override_settings(STATIC_ROOT=empty_static_root, BASE_DIR=tmp_path):
        response = client.get("/")

    assert response.status_code == 302
    assert response.url == reverse("ui:shipment_list")
