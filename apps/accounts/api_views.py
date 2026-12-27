"""JSON authentication and tenant-scoped account endpoints."""

from django.contrib.auth import authenticate, get_user_model, login, logout
from django.db import transaction
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import (
    ImporterClient,
    UserProfile,
    Workspace,
    WorkspaceMembership,
)
from apps.accounts.serializers import (
    ImporterClientSerializer,
    LoginSerializer,
    RegisterSerializer,
    WorkspaceSerializer,
)
from apps.accounts.services import (
    ACTIVE_WORKSPACE_SESSION_KEY,
    activate_workspace,
    active_workspace_for_request,
    create_workspace_for_user,
    workspaces_for_user,
)

User = get_user_model()


def _session_data(request) -> dict:
    user = request.user
    if not user.is_authenticated:
        return {"authenticated": False, "user": None, "active_workspace": None, "workspaces": []}
    workspace = active_workspace_for_request(request)
    return {
        "authenticated": True,
        "user": {
            "id": user.pk,
            "username": user.get_username(),
            "email": user.email,
        },
        "active_workspace": (
            WorkspaceSerializer(workspace, context={"request": request}).data
            if workspace is not None
            else None
        ),
        "workspaces": WorkspaceSerializer(
            workspaces_for_user(user),
            many=True,
            context={"request": request},
        ).data,
    }


def _activate_default_workspace(request) -> None:
    current = active_workspace_for_request(request)
    if current is not None:
        activate_workspace(request, current)
        return
    profile = (
        UserProfile.objects.filter(user=request.user)
        .only(
            "default_workspace_id",
        )
        .first()
    )
    workspace = None
    if profile is not None and profile.default_workspace_id is not None:
        workspace = (
            workspaces_for_user(request.user)
            .filter(
                pk=profile.default_workspace_id,
            )
            .first()
        )
    if workspace is None:
        workspace = workspaces_for_user(request.user).first()
    if workspace is not None:
        activate_workspace(request, workspace)


@method_decorator(ensure_csrf_cookie, name="dispatch")
class AuthCsrfView(APIView):
    authentication_classes = ()
    permission_classes = (AllowAny,)

    def get(self, request):
        return Response({"detail": "CSRF cookie set."})


@method_decorator(csrf_protect, name="dispatch")
class AuthLoginView(APIView):
    authentication_classes = ()
    permission_classes = (AllowAny,)

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        identity = serializer.validated_data["username"].strip()
        username = (
            User.objects.filter(email__iexact=identity).values_list("username", flat=True).first()
            or identity
        )
        user = authenticate(
            request,
            username=username,
            password=serializer.validated_data["password"],
        )
        if user is None:
            raise ValidationError({"detail": "Invalid username or password."})
        login(request, user)
        _activate_default_workspace(request)
        return Response(_session_data(request))


@method_decorator(csrf_protect, name="dispatch")
class AuthRegisterView(APIView):
    authentication_classes = ()
    permission_classes = (AllowAny,)

    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        with transaction.atomic():
            user = User.objects.create_user(
                username=data["username"],
                email=data["email"],
                password=data["password"],
            )
            UserProfile.objects.create(
                user=user,
                company_name=data["company_name"],
                phone=data.get("phone", ""),
            )
            workspace = create_workspace_for_user(user, data["company_name"])
        login(request, user)
        activate_workspace(request, workspace)
        return Response(_session_data(request), status=status.HTTP_201_CREATED)


class AuthSessionView(APIView):
    permission_classes = (AllowAny,)

    def get(self, request):
        return Response(_session_data(request))


class AuthMeView(APIView):
    """The signed-in profile, active workspace, and the workspace's plan label."""

    permission_classes = (IsAuthenticated,)

    def get(self, request):
        from apps.billing.services import usage_payload

        workspace = active_workspace_for_request(request)
        payload = usage_payload(workspace=workspace, shipments=[])
        session = _session_data(request)
        return Response(
            {
                **session,
                "profile": {
                    "company_name": getattr(
                        getattr(request.user, "profile", None), "company_name", ""
                    ),
                    "phone": getattr(getattr(request.user, "profile", None), "phone", ""),
                },
                "plan": payload["plan"],
                "usage": {
                    "processed_shipments": payload["cycle"]["processed_shipments"],
                    "cycle_start": payload["cycle"]["start"],
                    "cycle_end": payload["cycle"]["end"],
                },
            }
        )


class AuthLogoutView(APIView):
    permission_classes = (IsAuthenticated,)

    def post(self, request):
        logout(request)
        return Response(status=status.HTTP_204_NO_CONTENT)


class WorkspaceViewSet(viewsets.ModelViewSet):
    serializer_class = WorkspaceSerializer
    permission_classes = (IsAuthenticated,)

    def get_queryset(self):
        return workspaces_for_user(self.request.user)

    def _require_workspace_admin(self, workspace: Workspace) -> None:
        role = (
            workspace.memberships.filter(
                user=self.request.user,
            )
            .values_list("role", flat=True)
            .first()
        )
        if role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Workspace owner or admin permission is required.")

    def perform_create(self, serializer):
        workspace = serializer.save(created_by=self.request.user)
        WorkspaceMembership.objects.create(
            workspace=workspace,
            user=self.request.user,
            role=WorkspaceMembership.Role.OWNER,
        )
        if active_workspace_for_request(self.request) is None:
            activate_workspace(self.request, workspace)

    def perform_update(self, serializer):
        self._require_workspace_admin(self.get_object())
        serializer.save()

    def destroy(self, request, *args, **kwargs):
        workspace = self.get_object()
        self._require_workspace_admin(workspace)
        workspace.is_active = False
        workspace.save(update_fields=("is_active", "updated_at"))
        if str(request.session.get(ACTIVE_WORKSPACE_SESSION_KEY)) == str(workspace.pk):
            request.session.pop(ACTIVE_WORKSPACE_SESSION_KEY, None)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("post",))
    def activate(self, request, pk=None):
        workspace = self.get_object()
        activate_workspace(request, workspace)
        return Response(_session_data(request))


class ImporterClientViewSet(viewsets.ModelViewSet):
    serializer_class = ImporterClientSerializer
    permission_classes = (IsAuthenticated,)

    def get_queryset(self):
        workspace = active_workspace_for_request(self.request)
        if workspace is None:
            return ImporterClient.objects.none()
        return ImporterClient.objects.filter(
            workspace=workspace,
            is_active=True,
        )

    def perform_create(self, serializer):
        workspace = active_workspace_for_request(self.request)
        if workspace is None:
            raise ValidationError(
                {"workspace": "Create or activate a workspace before adding clients."}
            )
        serializer.save(workspace=workspace, created_by=self.request.user)

    def perform_update(self, serializer):
        if active_workspace_for_request(self.request) is None:
            raise ValidationError({"workspace": "No active workspace is selected."})
        serializer.save()

    def destroy(self, request, *args, **kwargs):
        client = self.get_object()
        client.is_active = False
        client.save(update_fields=("is_active", "updated_at"))
        return Response(status=status.HTTP_204_NO_CONTENT)
