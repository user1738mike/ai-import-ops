from django.contrib.auth import login
from django.contrib.auth.mixins import LoginRequiredMixin
from django.db import transaction
from django.http import Http404, HttpResponseBadRequest
from django.shortcuts import get_object_or_404, redirect
from django.views import View
from django.views.generic import FormView

from apps.accounts.forms import RegisterForm
from apps.accounts.models import UserProfile
from apps.accounts.services import (
    activate_workspace,
    create_workspace_for_user,
    workspaces_for_user,
)


class RegisterView(FormView):
    """Create an importer account and profile, then start onboarding."""

    template_name = "accounts/register.html"
    form_class = RegisterForm

    def form_valid(self, form):
        with transaction.atomic():
            user = form.save()
            UserProfile.objects.create(
                user=user,
                company_name=form.cleaned_data["company_name"],
                phone=form.cleaned_data["phone"],
            )
            workspace = create_workspace_for_user(
                user,
                form.cleaned_data["company_name"],
            )
        login(
            self.request,
            user,
            backend="django.contrib.auth.backends.ModelBackend",
        )
        activate_workspace(self.request, workspace)
        return redirect("ui:onboarding_start")


class WorkspaceSwitchView(LoginRequiredMixin, View):
    """Activate a workspace the signed-in user belongs to."""

    def post(self, request, *args, **kwargs):
        workspace_id = request.POST.get("workspace_id")
        if not workspace_id:
            return HttpResponseBadRequest("A workspace selection is required.")
        try:
            workspace_id = int(workspace_id)
        except ValueError as exc:
            raise Http404 from exc
        workspace = get_object_or_404(
            workspaces_for_user(request.user),
            pk=workspace_id,
        )
        activate_workspace(request, workspace)
        return redirect("ui:shipment_list")
