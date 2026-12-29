"""JSON serializers for workspace, client, and authentication APIs."""

import re

from django.contrib.auth import get_user_model, password_validation
from pydantic import ValidationError as PydanticValidationError
from rest_framework import serializers
from rest_framework.validators import UniqueValidator

from apps.accounts.models import ImporterClient, Workspace
from apps.accounts.schemas import WorkspacePlanConfig
from apps.accounts.services import active_workspace_for_request

User = get_user_model()

KRA_PIN_PATTERN = r"[A-Z][0-9]{9}[A-Z]"


class WorkspaceSerializer(serializers.ModelSerializer):
    role = serializers.SerializerMethodField()
    plan_config = serializers.JSONField(required=False, allow_null=True)

    class Meta:
        model = Workspace
        fields = (
            "id",
            "name",
            "kra_pin",
            "plan_config",
            "is_active",
            "role",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("id", "is_active", "role", "created_at", "updated_at")

    def validate_kra_pin(self, value: str) -> str:
        """Blank clears the PIN; anything else must be a KRA-shaped PIN.

        Format only: the platform does not pretend to verify that KRA issued it,
        and a wrong-but-well-formed PIN is caught by pre-flight, not here.
        """
        pin = (value or "").strip().upper()
        if not pin:
            return ""
        if not re.fullmatch(KRA_PIN_PATTERN, pin):
            raise serializers.ValidationError(
                "KRA PIN must look like P051234567X — one letter, nine digits, one letter."
            )
        return pin

    def get_role(self, workspace: Workspace) -> str | None:
        request = self.context.get("request")
        if request is None or not request.user.is_authenticated:
            return None
        return (
            workspace.memberships.filter(
                user_id=request.user.pk,
            )
            .values_list("role", flat=True)
            .first()
        )

    def validate_plan_config(self, value):
        if value is None:
            return None
        try:
            return WorkspacePlanConfig.model_validate(value).model_dump(mode="json")
        except PydanticValidationError as exc:
            raise serializers.ValidationError(str(exc)) from exc


class ImporterClientSerializer(serializers.ModelSerializer):
    class Meta:
        model = ImporterClient
        fields = (
            "id",
            "name",
            "email",
            "phone",
            "tax_id",
            "address",
            "tier",
            "is_active",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("id", "is_active", "created_at", "updated_at")

    def validate_name(self, value: str) -> str:
        request = self.context.get("request")
        workspace = (
            active_workspace_for_request(request)
            if request is not None and request.user.is_authenticated
            else None
        )
        if workspace is not None:
            clients = ImporterClient.objects.filter(workspace=workspace, name=value)
            if self.instance is not None:
                clients = clients.exclude(pk=self.instance.pk)
            if clients.exists():
                raise serializers.ValidationError(
                    "A client with this name already exists in the active workspace."
                )
        return value


class RegisterSerializer(serializers.Serializer):
    username = serializers.CharField(
        max_length=150,
        validators=[UniqueValidator(queryset=User.objects.all())],
    )
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)
    company_name = serializers.CharField(max_length=255)
    phone = serializers.CharField(max_length=32, required=False, allow_blank=True)

    def validate_email(self, value: str) -> str:
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate_password(self, value: str) -> str:
        password_validation.validate_password(value)
        return value


class LoginSerializer(serializers.Serializer):
    username = serializers.CharField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)
