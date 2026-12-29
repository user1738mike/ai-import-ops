"""Token-only portal routes. No session, no account: the URL is the capability."""

from django.urls import path

from apps.portal.views import PortalDetailView, PortalQuestionView, PortalUploadView

urlpatterns = [
    path("<uuid:token>/", PortalDetailView.as_view(), name="portal-detail"),
    path("<uuid:token>/upload/", PortalUploadView.as_view(), name="portal-upload"),
    path("<uuid:token>/question/", PortalQuestionView.as_view(), name="portal-question"),
]
