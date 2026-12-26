from django.contrib import admin

from apps.documents.models import Document, DocumentFieldVerification, ExtractionRun

admin.site.register((Document, ExtractionRun, DocumentFieldVerification))
