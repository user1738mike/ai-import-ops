"""Persist uploaded PDFs and their extraction audit records."""

from __future__ import annotations

import hashlib
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import UploadedFile
from django.db import transaction

from apps.compliance.services.consistency import run_consistency_checks
from apps.documents.models import Document, ExtractionRun
from apps.documents.services.layouts import record_sample
from apps.documents.services.pipeline import extract_document
from apps.shipments.models import Shipment

User = get_user_model()


def save_uploaded_document(
    shipment: Shipment,
    document_type: str,
    uploaded_file: UploadedFile,
    uploaded_by: User | None = None,
) -> Document:
    """Extract and persist one PDF for a shipment, preserving file and field provenance."""
    digest = hashlib.sha256()
    uploaded_file.seek(0)
    try:
        with tempfile.TemporaryDirectory() as temporary_directory:
            temporary_path = Path(temporary_directory) / "upload.pdf"
            with temporary_path.open("wb") as temporary_file:
                for chunk in uploaded_file.chunks():
                    digest.update(chunk)
                    temporary_file.write(chunk)
            extraction = extract_document(
                temporary_path,
                document_type,
                document_id=uploaded_file.name,
                workspace=shipment.workspace,
            )
    finally:
        uploaded_file.seek(0)

    fields = {
        name: {
            "value": field.value,
            "confidence": field.confidence,
            "source_snippet": field.source_snippet,
            "page_number": field.page_number,
            "method": field.method,
            **(
                {"bounding_box": field.bounding_box.model_dump(mode="json")}
                if field.bounding_box is not None
                else {}
            ),
        }
        for name, field in extraction.fields.items()
    }
    with transaction.atomic():
        document = Document.objects.create(
            shipment=shipment,
            document_type=document_type,
            file=uploaded_file,
            original_filename=Path(uploaded_file.name).name,
            file_hash=digest.hexdigest(),
            uploaded_by=uploaded_by,
        )
        run = ExtractionRun.objects.create(
            document=document,
            extractor_used=extraction.extractor_used,
            fields=fields,
            errors=extraction.errors,
            supplier_layout_id=extraction.supplier_layout_id,
            layout_similarity=extraction.layout_similarity,
        )
        # Count this document toward its supplier's layout (incrementing the
        # layout it used, or learning toward the next one).
        record_sample(
            workspace=shipment.workspace,
            document_type=document_type,
            values=extraction.to_field_values(),
            fingerprint=extraction.layout_fingerprint or {},
            run=run,
        )
        # Internal arithmetic and plausibility, so a later conflict can weigh
        # which of two documents is the weaker witness.
        run_consistency_checks(run)
    return document
