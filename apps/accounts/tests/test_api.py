"""Tests for authentication, workspace, and importer-client APIs."""

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import ImporterClient, UserProfile, Workspace, WorkspaceMembership
from apps.shipments.models import Shipment

PASSWORD = "Onboarding-Strong-Password-748!"


@pytest.mark.django_db
def test_registration_creates_workspace_and_session():
    client = APIClient()
    response = client.post(
        reverse("auth-register"),
        {
            "username": "workspace-owner",
            "email": "owner@example.com",
            "password": PASSWORD,
            "company_name": "Coast Traders",
        },
        format="json",
    )

    assert response.status_code == 201, response.data
    user = get_user_model().objects.get(username="workspace-owner")
    workspace = Workspace.objects.get(name="Coast Traders")
    assert WorkspaceMembership.objects.get(workspace=workspace, user=user).role == "owner"
    assert user.profile.default_workspace == workspace
    assert workspace.plan_config is None
    assert response.data["active_workspace"]["id"] == workspace.pk
    assert client.get(reverse("auth-session")).data["authenticated"] is True

    assert client.post(reverse("auth-logout"), {}, format="json").status_code == 204
    assert (
        client.post(
            reverse("auth-login"),
            {"username": user.email, "password": PASSWORD},
            format="json",
        ).status_code
        == 200
    )


@pytest.mark.django_db
def test_workspace_and_client_crud_is_scoped_to_active_workspace():
    user = get_user_model().objects.create_user(username="broker", password=PASSWORD)
    client = APIClient()
    client.force_authenticate(user=user)

    first = client.post(
        reverse("workspace-list"),
        {"name": "Broker Workspace"},
        format="json",
    )
    second = client.post(
        reverse("workspace-list"),
        {"name": "Importer Workspace"},
        format="json",
    )
    assert first.status_code == 201, first.data
    assert second.status_code == 201, second.data

    created_client = client.post(
        reverse("importer-client-list"),
        {"name": "Nairobi Retail", "tax_id": "P051234567X"},
        format="json",
    )
    assert created_client.status_code == 201, created_client.data
    client_id = created_client.data["id"]
    assert client.get(reverse("importer-client-list")).data[0]["name"] == "Nairobi Retail"
    shipment = client.post(
        reverse("shipment-list"),
        {
            "reference": "SHP-CLIENT-LINK",
            "importer_name": "Nairobi Retail",
            "importer_client": client_id,
        },
        format="json",
    )
    assert shipment.status_code == 201, shipment.data
    assert shipment.data["importer_client"] == client_id
    client_update = client.patch(
        reverse("importer-client-detail", kwargs={"pk": client_id}),
        {"phone": "+254700000001"},
        format="json",
    )
    assert client_update.status_code == 200
    assert client_update.data["phone"] == "+254700000001"
    activated = client.post(
        reverse("workspace-activate", kwargs={"pk": second.data["id"]}),
        {},
        format="json",
    )
    assert activated.status_code == 200
    assert activated.data["active_workspace"]["id"] == second.data["id"]
    assert client.get(reverse("importer-client-list")).data == []
    assert (
        client.get(reverse("importer-client-detail", kwargs={"pk": client_id})).status_code == 404
    )
    second_client = client.post(
        reverse("importer-client-list"),
        {"name": "Mombasa Imports"},
        format="json",
    )
    assert second_client.status_code == 201, second_client.data
    cross_workspace_shipment = client.post(
        reverse("shipment-list"),
        {
            "reference": "SHP-CROSS-CLIENT",
            "importer_name": "Nairobi Retail",
            "importer_client": client_id,
        },
        format="json",
    )
    assert cross_workspace_shipment.status_code == 400
    deactivated_client = client.delete(
        reverse("importer-client-detail", kwargs={"pk": second_client.data["id"]})
    )
    assert deactivated_client.status_code == 204
    assert client.get(reverse("importer-client-list")).data == []

    updated = client.patch(
        reverse("workspace-detail", kwargs={"pk": second.data["id"]}),
        {
            "plan_config": {
                "currency": "KES",
                "monthly_base_fee": None,
                "per_shipment_fee": None,
                "included_shipments": 50,
            },
        },
        format="json",
    )
    assert updated.status_code == 200, updated.data
    assert updated.data["plan_config"]["monthly_base_fee"] is None

    invalid = client.patch(
        reverse("workspace-detail", kwargs={"pk": second.data["id"]}),
        {"plan_config": {"monthly_base_fee": "10.00"}},
        format="json",
    )
    assert invalid.status_code == 400

    deactivated = client.delete(reverse("workspace-detail", kwargs={"pk": second.data["id"]}))
    assert deactivated.status_code == 204
    assert not Workspace.objects.get(pk=second.data["id"]).is_active


@pytest.mark.django_db
def test_workspace_members_can_access_shared_shipments_but_not_other_tenants():
    owner = get_user_model().objects.create_user(username="owner", password=PASSWORD)
    member = get_user_model().objects.create_user(username="member", password=PASSWORD)
    outsider = get_user_model().objects.create_user(username="outsider", password=PASSWORD)
    workspace = Workspace.objects.create(name="Shared", created_by=owner)
    WorkspaceMembership.objects.create(
        workspace=workspace,
        user=owner,
        role=WorkspaceMembership.Role.OWNER,
    )
    WorkspaceMembership.objects.create(
        workspace=workspace,
        user=member,
        role=WorkspaceMembership.Role.MEMBER,
    )
    for user in (owner, member):
        UserProfile.objects.create(user=user, company_name=user.username)
    owner.profile.default_workspace = workspace
    owner.profile.save(update_fields=("default_workspace",))
    member.profile.default_workspace = workspace
    member.profile.save(update_fields=("default_workspace",))
    shipment = Shipment.objects.create(
        reference="SHP-SHARED-001",
        importer_name="Nairobi Retail",
        workspace=workspace,
        created_by=owner,
    )

    member_client = APIClient()
    member_client.force_authenticate(user=member)
    outsider_client = APIClient()
    outsider_client.force_authenticate(user=outsider)

    assert (
        member_client.get(reverse("shipment-detail", kwargs={"pk": shipment.pk})).status_code == 200
    )
    assert outsider_client.get(reverse("shipment-list")).data == []
    assert (
        outsider_client.get(reverse("shipment-detail", kwargs={"pk": shipment.pk})).status_code
        == 404
    )


@pytest.mark.django_db
def test_client_without_workspace_cannot_create_importer_client():
    user = get_user_model().objects.create_user(
        username="no-workspace",
        password=PASSWORD,
    )
    client = APIClient()
    client.force_authenticate(user=user)

    response = client.post(
        reverse("importer-client-list"),
        {"name": "Unattached Client"},
        format="json",
    )

    assert response.status_code == 400
    assert ImporterClient.objects.count() == 0
