# Align document persistence with the extraction audit contract.

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("documents", "0002_initial"),
        ("shipments", "0001_initial"),
    ]

    operations = [
        migrations.RenameField(
            model_name="document",
            old_name="sha256",
            new_name="file_hash",
        ),
        migrations.AlterField(
            model_name="document",
            name="document_type",
            field=models.CharField(
                choices=[
                    ("commercial_invoice", "Commercial invoice"),
                    ("export_declaration", "Export declaration"),
                    ("draft_bl", "Draft bill of lading"),
                    ("freight_invoice", "Freight invoice"),
                ],
                max_length=32,
            ),
        ),
        migrations.AlterField(
            model_name="document",
            name="file",
            field=models.FileField(upload_to="documents/%Y/%m/"),
        ),
        migrations.AlterField(
            model_name="document",
            name="uploaded_at",
            field=models.DateTimeField(auto_now_add=True),
        ),
        migrations.AlterField(
            model_name="document",
            name="shipment",
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.CASCADE,
                related_name="documents",
                to="shipments.shipment",
            ),
        ),
        migrations.AlterField(
            model_name="extractionrun",
            name="document",
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.CASCADE,
                related_name="extraction_runs",
                to="documents.document",
            ),
        ),
        migrations.AlterField(
            model_name="extractionrun",
            name="extractor_used",
            field=models.CharField(
                choices=[
                    ("llm", "LLM"),
                    ("fallback", "Fallback"),
                    ("manual", "Manual"),
                    ("none", "None"),
                ],
                max_length=16,
            ),
        ),
        migrations.AlterField(
            model_name="extractionrun",
            name="created_at",
            field=models.DateTimeField(auto_now_add=True),
        ),
    ]
