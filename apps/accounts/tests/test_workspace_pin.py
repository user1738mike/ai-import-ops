"""The agency KRA PIN: stored on the workspace, edited by owners/admins only."""

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import UserProfile, Workspace, WorkspaceMembership

PASSWORD = "Onboarding-Strong-Password-748!"


def _workspace_with_owner(username: str = "pin-owner") -> tuple[Workspace, object]:
    user = get_user_model().objects.create_user(username=username, password=PASSWORD)
    workspace = Workspace.objects.create(name="Coast Customs", created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=user, role=WorkspaceMembership.Role.OWNER
    )
    UserProfile.objects.create(
        user=user, company_name=workspace.name, default_workspace=workspace
    )
    return workspace, user


@pytest.mark.django_db
def test_workspace_starts_without_a_pin():
    workspace, _ = _workspace_with_owner()

    assert workspace.kra_pin == ""


@pytest.mark.django_db
def test_owner_sets_and_clears_the_agency_pin():
    workspace, user = _workspace_with_owner()
    client = APIClient()
    client.force_authenticate(user=user)
    url = reverse("workspace-detail", args=[workspace.pk])

    response = client.patch(url, {"kra_pin": "p051234567x"}, format="json")

    assert response.status_code == 200, response.data
    workspace.refresh_from_db()
    assert workspace.kra_pin == "P051234567X"  # normalised to upper case
    assert response.data["kra_pin"] == "P051234567X"

    cleared = client.patch(url, {"kra_pin": ""}, format="json")

    assert cleared.status_code == 200, cleared.data
    workspace.refresh_from_db()
    assert workspace.kra_pin == ""


@pytest.mark.django_db
@pytest.mark.parametrize(
    "candidate",
    ["P051234567", "051234567X", "P05123456X", "PP51234567X", "P05123456789X", "not-a-pin"],
)
def test_malformed_pins_are_rejected(candidate):
    workspace, user = _workspace_with_owner("pin-owner-invalid")
    client = APIClient()
    client.force_authenticate(user=user)

    response = client.patch(
        reverse("workspace-detail", args=[workspace.pk]),
        {"kra_pin": candidate},
        format="json",
    )

    assert response.status_code == 400
    assert "kra_pin" in response.data
    workspace.refresh_from_db()
    assert workspace.kra_pin == ""


@pytest.mark.django_db
def test_plain_members_cannot_write_the_pin():
    workspace, owner = _workspace_with_owner()
    member = get_user_model().objects.create_user(username="pin-member", password=PASSWORD)
    WorkspaceMembership.objects.create(
        workspace=workspace, user=member, role=WorkspaceMembership.Role.MEMBER
    )
    client = APIClient()
    client.force_authenticate(user=member)

    response = client.patch(
        reverse("workspace-detail", args=[workspace.pk]),
        {"kra_pin": "P051234567X"},
        format="json",
    )

    assert response.status_code == 403
    workspace.refresh_from_db()
    assert workspace.kra_pin == ""


@pytest.mark.django_db
def test_pin_never_leaks_across_tenants():
    mine, me = _workspace_with_owner()
    theirs, _ = _workspace_with_owner("other-owner")
    mine.kra_pin = "P051234567X"
    mine.save(update_fields=["kra_pin"])
    theirs.kra_pin = "P059999999Y"
    theirs.save(update_fields=["kra_pin"])

    client = APIClient()
    client.force_authenticate(user=me)

    listing = client.get(reverse("workspace-list"))

    assert listing.status_code == 200
    pins = {row["id"]: row["kra_pin"] for row in listing.data}
    assert pins[mine.pk] == "P051234567X"
    assert theirs.pk not in pins
