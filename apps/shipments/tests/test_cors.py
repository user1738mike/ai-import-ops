"""Cross-origin request policy tests for the shipment API."""

from django.test import Client, override_settings


@override_settings(
    CORS_ALLOWED_ORIGINS=["https://app.example.com"],
    CORS_ALLOW_CREDENTIALS=True,
    CORS_ALLOWED_HEADERS=["accept", "content-type", "x-csrftoken"],
)
def test_preflight_allows_configured_frontend_with_credentials():
    response = Client().options(
        "/api/shipments/",
        HTTP_ORIGIN="https://app.example.com",
        HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
        HTTP_ACCESS_CONTROL_REQUEST_HEADERS="content-type,x-csrftoken",
    )

    assert response.status_code == 200
    assert response["Access-Control-Allow-Origin"] == "https://app.example.com"
    assert response["Access-Control-Allow-Credentials"] == "true"
    allowed_headers = response["Access-Control-Allow-Headers"]
    assert "content-type" in allowed_headers
    assert "x-csrftoken" in allowed_headers


@override_settings(CORS_ALLOWED_ORIGINS=["https://app.example.com"])
def test_preflight_does_not_allow_an_unconfigured_origin():
    response = Client().options(
        "/api/shipments/",
        HTTP_ORIGIN="https://attacker.example",
        HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
    )

    assert "Access-Control-Allow-Origin" not in response
