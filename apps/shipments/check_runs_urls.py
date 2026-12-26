"""Compliance check-run collection and detail routes."""

from rest_framework.routers import DefaultRouter

from apps.shipments.views import CheckRunViewSet

router = DefaultRouter()
router.register("", CheckRunViewSet, basename="check-run")

urlpatterns = router.urls
