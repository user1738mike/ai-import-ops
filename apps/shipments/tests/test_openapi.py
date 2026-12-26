"""OpenAPI endpoint tests for the public DRF routes."""

import pytest
from django.urls import reverse
from rest_framework.test import APIClient


@pytest.mark.django_db
def test_schema_endpoint_documents_shipment_check_and_upload_routes():
    response = APIClient().get(
        reverse("schema"),
        HTTP_ACCEPT="application/vnd.oai.openapi+json",
    )

    assert response.status_code == 200
    paths = response.data["paths"]
    assert "/api/shipments/" in paths
    assert {"get", "post"} <= paths["/api/shipments/"].keys()
    assert "/api/documents/upload/" in paths
    assert "/api/shipments/{shipment_id}/documents/" in paths
    assert "/api/shipments/{shipment_id}/check/" in paths
    assert {"get", "post"} <= paths["/api/shipments/{shipment_id}/check/"].keys()
    assert "/api/check-runs/" in paths

    upload = paths["/api/shipments/{shipment_id}/documents/"]["post"]
    assert "multipart/form-data" in upload["requestBody"]["content"]
    assert "201" in upload["responses"]

    client = APIClient()
    assert client.get(reverse("swagger-ui")).status_code == 200
