from django.contrib.auth.views import LoginView, LogoutView
from django.urls import path

from apps.accounts.views import RegisterView, WorkspaceSwitchView

app_name = "accounts"

urlpatterns = [
    path("register/", RegisterView.as_view(), name="register"),
    path("workspace/switch/", WorkspaceSwitchView.as_view(), name="workspace_switch"),
    path(
        "login/",
        LoginView.as_view(
            template_name="accounts/login.html",
            redirect_authenticated_user=True,
        ),
        name="login",
    ),
    path("logout/", LogoutView.as_view(), name="logout"),
]
