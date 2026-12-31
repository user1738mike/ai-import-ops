"""Root URL configuration."""

from django.conf import settings
from django.contrib import admin
from django.urls import include, path, re_path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

from apps.documents.views import DevSeedAcdView
from config.views import frontend_asset, frontend_index, frontend_spa_fallback

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path(
        "api/schema/swagger-ui/",
        SpectacularSwaggerView.as_view(url_name="schema"),
        name="swagger-ui",
    ),
    path("api/accounts/", include("apps.accounts.api_urls")),
    path("api/shipments/", include("apps.shipments.urls")),
    path("api/queue/", include("apps.shipments.queue_urls")),
    path("api/check-runs/", include("apps.shipments.check_runs_urls")),
    path("api/documents/", include("apps.documents.urls")),
    path("api/dev/seed-acd/", DevSeedAcdView.as_view(), name="dev-seed-acd"),
    path("api/settings/layouts/", include("apps.documents.layout_urls")),
    path("api/compliance/", include("apps.compliance.urls")),
    path("api/tariffs/", include("apps.landed_cost.urls")),
    path("api/simulator/", include("apps.landed_cost.simulator_urls")),
    path("api/billing/", include("apps.billing.urls")),
    path("api/inbox/", include("apps.inbox.urls")),
    path("api/portal/", include("apps.portal.portal_urls")),
    path("api/notifications/", include("apps.portal.notification_urls")),
    path("accounts/", include("apps.accounts.urls")),
    path("assets/<path:asset_path>", frontend_asset, name="frontend-asset"),
    path("", frontend_index, name="frontend-home"),
    path("", include("apps.shipments.urls_ui")),
]

if settings.DEBUG:
    urlpatterns.append(path("__debug__/", include("debug_toolbar.urls")))

# SPA deep links (for example /shipments/<id>/verify) are not Django routes;
# serve the built index for anything that is not API/admin/accounts/media or
# a Django-served static/template path handled above.
urlpatterns.append(
    re_path(
        r"^(?!api/|admin/|accounts/|media/|static/|assets/).*$",
        frontend_spa_fallback,
        name="frontend-spa-fallback",
    )
)
