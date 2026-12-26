"""Add a stable deduplication key for repeated checks of the same inputs."""

import hashlib
import json

from django.db import migrations, models


def backfill_document_set_hashes(apps, schema_editor):
    CheckRun = apps.get_model("shipments", "CheckRun")
    database = schema_editor.connection.alias
    for check_run in CheckRun.objects.using(database).all().iterator():
        result = check_run.result or {}
        extraction_run_ids = result.get("extraction_run_ids", {})
        if not isinstance(extraction_run_ids, dict):
            extraction_run_ids = {}
        document_ids = {
            document.document_type: document.pk
            for document in check_run.documents.all()
        }
        unextractable_types = set(result.get("unextractable_documents", []))
        inputs = {
            document_type: {
                "extraction_run_id": extraction_run_ids.get(document_type),
                "unextractable_document_id": (
                    document_ids.get(document_type)
                    if document_type in unextractable_types
                    else None
                ),
            }
            for document_type in (
                "commercial_invoice",
                "export_declaration",
                "draft_bl",
                "freight_invoice",
            )
        }
        canonical = json.dumps(
            inputs,
            sort_keys=True,
            separators=(",", ":"),
        )
        check_run.document_set_hash = hashlib.sha256(
            canonical.encode("utf-8")
        ).hexdigest()
        check_run.save(using=database, update_fields=("document_set_hash",))


class Migration(migrations.Migration):
    dependencies = [
        ("shipments", "0002_shipment_audit_fields"),
    ]

    operations = [
        migrations.AddField(
            model_name="checkrun",
            name="document_set_hash",
            field=models.CharField(db_index=True, max_length=64, null=True),
        ),
        migrations.RunPython(
            backfill_document_set_hashes,
            reverse_code=migrations.RunPython.noop,
        ),
        migrations.AlterField(
            model_name="checkrun",
            name="document_set_hash",
            field=models.CharField(db_index=True, max_length=64),
        ),
    ]
