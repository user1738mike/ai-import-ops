"""Exception-queue routes, mounted at /api/queue/."""

from django.urls import path

from apps.shipments.views import ExceptionQueueView, QueueBulkAcceptView

urlpatterns = [
    path("", ExceptionQueueView.as_view(), name="exception-queue"),
    path("bulk-accept/", QueueBulkAcceptView.as_view(), name="exception-queue-bulk-accept"),
]
