from django.apps import AppConfig


class ShipmentsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.shipments"

    def ready(self) -> None:
        from apps.shipments import signals  # noqa: F401  (registers receivers)
