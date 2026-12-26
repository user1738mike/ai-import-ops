"""Validate pipeline output against per-document expected extraction JSON."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from django.core.management.base import BaseCommand, CommandError

from apps.documents.extractors.errors import ExtractionError
from apps.documents.extractors.schema import DOCUMENT_SCHEMAS
from apps.documents.services.pipeline import extract_document
from apps.documents.services.validation import ValidationReport, compare_extraction


class Command(BaseCommand):
    """Run extraction validation over a directory of PDF/expected-value pairs."""

    help = "Validate extracted fields against matching .expected.json files."

    def add_arguments(self, parser) -> None:
        """Add the required PDF fixture directory argument."""
        parser.add_argument("--dir", required=True, type=Path, dest="directory")

    def handle(self, *args, **options) -> None:
        """Extract each PDF, compare its expected values, print results, and fail on mismatches."""
        directory: Path = options["directory"]
        if not directory.is_dir():
            raise CommandError(f"validation directory does not exist: {directory}")

        pdf_paths = sorted(directory.glob("*.pdf"))
        if not pdf_paths:
            raise CommandError(f"no PDF documents found in: {directory}")

        rows: list[tuple[str, ...]] = []
        total_fields = 0
        passed_fields = 0
        failed_fields = 0
        missing_snippet_count = 0
        missing_page_count = 0

        for pdf_path in pdf_paths:
            expected_path = pdf_path.with_suffix(".expected.json")
            if not expected_path.is_file():
                rows.append(
                    (
                        pdf_path.name,
                        "expected JSON",
                        "present",
                        "missing",
                        "-",
                        "no",
                        "no",
                        "FAIL",
                    )
                )
                total_fields += 1
                failed_fields += 1
                continue

            payload = self._read_expected(expected_path)
            document_type = self._document_type(payload, pdf_path)
            expected = self._expected_fields(payload, expected_path)
            try:
                actual = extract_document(pdf_path, document_type)
            except ExtractionError as exc:
                rows.append(
                    (
                        pdf_path.name,
                        "PDF extraction",
                        "extractable text",
                        str(exc),
                        "-",
                        "no",
                        "no",
                        "FAIL",
                    )
                )
                total_fields += 1
                failed_fields += 1
                continue

            report = compare_extraction(expected, actual)
            total_fields += report.total_fields
            passed_fields += report.passed_fields
            failed_fields += report.failed_fields
            missing_snippet_count += len(report.missing_snippets)
            missing_page_count += len(report.missing_pages)
            rows.extend(self._report_rows(pdf_path.name, expected, actual.fields, report))

        self._write_table(rows)
        self.stdout.write(
            "Summary: "
            f"total fields={total_fields}, passed={passed_fields}, "
            f"failed={failed_fields}, missing_snippet_count={missing_snippet_count}, "
            f"missing_page_count={missing_page_count}"
        )
        if failed_fields:
            raise CommandError("Extraction validation failed.", returncode=1)

    @staticmethod
    def _read_expected(expected_path: Path) -> dict[str, Any]:
        """Read and validate one expected JSON object, surfacing malformed fixtures."""
        try:
            payload = json.loads(expected_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise CommandError(f"cannot read expected values from {expected_path}: {exc}") from exc
        if not isinstance(payload, dict):
            raise CommandError(f"expected JSON must be an object: {expected_path}")
        return payload

    @staticmethod
    def _document_type(payload: dict[str, Any], pdf_path: Path) -> str:
        """Resolve the document schema from expected JSON or a canonical filename prefix."""
        document_type = payload.get("document_type")
        if isinstance(document_type, str) and document_type in DOCUMENT_SCHEMAS:
            return document_type
        for known_type in DOCUMENT_SCHEMAS:
            if pdf_path.stem.lower().startswith(known_type):
                return known_type
        raise CommandError(
            f"set document_type in the expected JSON for document: {pdf_path.name}"
        )

    @staticmethod
    def _expected_fields(payload: dict[str, Any], expected_path: Path) -> dict[str, Any]:
        """Return the expected field map, accepting either a fields object or flat JSON."""
        fields = payload.get("fields")
        if fields is None:
            fields = {key: value for key, value in payload.items() if key != "document_type"}
        if not isinstance(fields, dict) or not all(isinstance(key, str) for key in fields):
            raise CommandError(f"expected fields must be an object: {expected_path}")
        return fields

    @staticmethod
    def _report_rows(
        document_name: str,
        expected: dict[str, Any],
        actual_fields: dict[str, Any],
        report: ValidationReport,
    ) -> list[tuple[str, ...]]:
        """Format one comparison report as table rows without performing comparisons."""
        failed_names = {failure.field_name for failure in report.failures}
        rows = []
        for field_name, expected_value in expected.items():
            extracted = actual_fields.get(field_name)
            actual_value = extracted.value if extracted is not None else None
            source_snippet = extracted.source_snippet if extracted is not None else None
            page_number = extracted.page_number if extracted is not None else None
            rows.append(
                (
                    document_name,
                    field_name,
                    Command._display(expected_value),
                    Command._display(actual_value),
                    f"{extracted.confidence:.2f}" if extracted is not None else "-",
                    "yes" if isinstance(source_snippet, str) and source_snippet.strip() else "no",
                    "yes"
                    if isinstance(page_number, int)
                    and not isinstance(page_number, bool)
                    and page_number >= 1
                    else "no",
                    "FAIL" if field_name in failed_names else "PASS",
                )
            )
        return rows

    @staticmethod
    def _display(value: Any) -> str:
        """Render expected/extracted values in a readable single table cell."""
        return "null" if value is None else str(value)

    def _write_table(self, rows: list[tuple[str, ...]]) -> None:
        """Print the validation rows in a dependency-free aligned table."""
        headers = (
            "document",
            "field",
            "expected",
            "extracted",
            "confidence",
            "source_snippet_present",
            "page_number_present",
            "result",
        )
        widths = [
            max([len(headers[index]), *(len(row[index]) for row in rows)])
            for index in range(len(headers))
        ]
        self.stdout.write(" | ".join(header.ljust(widths[i]) for i, header in enumerate(headers)))
        self.stdout.write("-+-".join("-" * width for width in widths))
        for row in rows:
            self.stdout.write(" | ".join(value.ljust(widths[i]) for i, value in enumerate(row)))
