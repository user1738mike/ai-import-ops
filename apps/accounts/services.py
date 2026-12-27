"""Workspace membership and active-workspace helpers."""

from django.db import transaction

from apps.accounts.models import UserProfile, Workspace, WorkspaceMembership

ACTIVE_WORKSPACE_SESSION_KEY = "active_workspace_id"


def workspaces_for_user(user):
    if not user.is_authenticated:
        return Workspace.objects.none()
    return Workspace.objects.filter(
        is_active=True,
        memberships__user=user,
    ).distinct()


def active_workspace_for_request(request) -> Workspace | None:
    """Resolve the caller's active workspace, tolerating session-less requests.

    Schema generation (drf-spectacular) builds throwaway requests that carry a
    user but no session. Such callers fall through to the profile default
    instead of raising AttributeError.
    """
    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return None
    workspaces = workspaces_for_user(user)
    session = getattr(request, "session", None)
    selected_id = session.get(ACTIVE_WORKSPACE_SESSION_KEY) if session is not None else None
    if selected_id is not None:
        workspace = workspaces.filter(pk=selected_id).first()
        if workspace is not None:
            return workspace
    profile = (
        UserProfile.objects.filter(user=request.user)
        .only(
            "default_workspace_id",
        )
        .first()
    )
    if profile is not None and profile.default_workspace_id is not None:
        workspace = workspaces.filter(pk=profile.default_workspace_id).first()
        if workspace is not None:
            return workspace
    # A caller who belongs to exactly one workspace does not need to have chosen
    # it: the single membership is the selection. Anyone with several still has
    # to activate one explicitly.
    return workspaces.order_by("pk").first()


def activate_workspace(request, workspace: Workspace) -> None:
    if not workspaces_for_user(request.user).filter(pk=workspace.pk).exists():
        raise ValueError("The user is not a member of this workspace.")
    request.session[ACTIVE_WORKSPACE_SESSION_KEY] = workspace.pk
    UserProfile.objects.filter(user=request.user).update(default_workspace=workspace)


@transaction.atomic
def create_workspace_for_user(user, name: str) -> Workspace:
    workspace = Workspace.objects.create(name=name, created_by=user)
    WorkspaceMembership.objects.create(
        workspace=workspace,
        user=user,
        role=WorkspaceMembership.Role.OWNER,
    )
    UserProfile.objects.filter(user=user).update(default_workspace=workspace)
    return workspace
