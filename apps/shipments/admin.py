from django.contrib import admin

from apps.shipments.models import CheckRun, Shipment

admin.site.register((Shipment, CheckRun))
