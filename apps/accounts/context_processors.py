"""Workspace data shared by authenticated templates."""

from apps.accounts.services import active_workspace_for_request, workspaces_for_user


def workspace_context(request):
    if not request.user.is_authenticated:
        return {"active_workspace": None, "user_workspaces": ()}
    return {
        "active_workspace": active_workspace_for_request(request),
        "user_workspaces": workspaces_for_user(request.user),
    }
