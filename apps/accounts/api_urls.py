"""Account JSON API routes."""

from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.accounts.api_views import (
    AuthCsrfView,
    AuthLoginView,
    AuthLogoutView,
    AuthMeView,
    AuthRegisterView,
    AuthSessionView,
    ImporterClientViewSet,
    WorkspaceViewSet,
)
from apps.inbox.views import InboxSettingsTestConnectionView, InboxSettingsView

router = DefaultRouter()
router.register("workspaces", WorkspaceViewSet, basename="workspace")
router.register("importer-clients", ImporterClientViewSet, basename="importer-client")

urlpatterns = [
    path("auth/csrf/", AuthCsrfView.as_view(), name="auth-csrf"),
    path("auth/session/", AuthSessionView.as_view(), name="auth-session"),
    path("auth/me/", AuthMeView.as_view(), name="auth-me"),
    path("auth/login/", AuthLoginView.as_view(), name="auth-login"),
    path("auth/logout/", AuthLogoutView.as_view(), name="auth-logout"),
    path("auth/register/", AuthRegisterView.as_view(), name="auth-register"),
    path(
        "inbox-settings/test-connection/",
        InboxSettingsTestConnectionView.as_view(),
        name="inbox-settings-test-connection",
    ),
    path(
        "inbox-settings/",
        InboxSettingsView.as_view(),
        name="inbox-settings",
    ),
    path("", include(router.urls)),
]
