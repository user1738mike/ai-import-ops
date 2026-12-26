"""OpenAPI endpoint tests for the public DRF routes."""

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import Workspace, WorkspaceMembership
from apps.accounts.services import ACTIVE_WORKSPACE_SESSION_KEY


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


@pytest.mark.django_db
def test_schema_endpoint_works_for_an_authenticated_workspace_member():
    """Regression: the schema view must not require a session on its request.

    drf-spectacular builds throwaway requests while generating the document.
    When the caller is signed in, the shipment serializer resolves the active
    workspace; that lookup used to touch request.session unconditionally and
    returned HTTP 500 for every authenticated visitor.
    """
    user = get_user_model().objects.create_user("schema-reviewer", password="pw")
    workspace = Workspace.objects.create(name="Schema workspace", created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace,
        user=user,
        role=WorkspaceMembership.Role.OWNER,
    )

    client = APIClient()
    client.force_login(user)
    session = client.session
    session[ACTIVE_WORKSPACE_SESSION_KEY] = workspace.pk
    session.save()

    response = client.get(
        reverse("schema"),
        HTTP_ACCEPT="application/vnd.oai.openapi+json",
    )

    assert response.status_code == 200
    assert "/api/shipments/" in response.data["paths"]
