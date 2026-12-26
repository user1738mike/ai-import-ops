# Align shipment and check-run persistence with the API contract.

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("shipments", "0001_initial"),
        ("documents", "0002_initial"),
    ]

    operations = [
        migrations.RenameField(
            model_name="shipment",
            old_name="shipment_reference",
            new_name="reference",
        ),
        migrations.AlterField(
            model_name="shipment",
            name="reference",
            field=models.CharField(max_length=64, unique=True),
        ),
        migrations.AddField(
            model_name="shipment",
            name="importer_name",
            field=models.CharField(default="", max_length=255),
            preserve_default=False,
        ),
        migrations.RemoveField(
            model_name="shipment",
            name="updated_at",
        ),
        migrations.AlterField(
            model_name="checkrun",
            name="rules_version",
            field=models.CharField(max_length=32),
        ),
        migrations.AlterField(
            model_name="checkrun",
            name="shipment",
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.CASCADE,
                related_name="check_runs",
                to="shipments.shipment",
            ),
        ),
        migrations.AddField(
            model_name="checkrun",
            name="created_at",
            field=models.DateTimeField(auto_now_add=True),
        ),
    ]
