from django.contrib import admin

from apps.accounts.models import ImporterClient, UserProfile, Workspace, WorkspaceMembership

admin.site.register((UserProfile, Workspace, WorkspaceMembership, ImporterClient))
