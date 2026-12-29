from django.contrib import admin

from apps.documents.models import (
    Document,
    DocumentDeletion,
    DocumentFieldVerification,
    ExtractionRun,
)

admin.site.register((Document, ExtractionRun, DocumentFieldVerification, DocumentDeletion))
