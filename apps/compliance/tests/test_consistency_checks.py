"""Internal consistency checks: arithmetic that must balance, bounds that cannot.

These checks look at one document at a time, so they are the only evidence the
copilot has when the rest of the packet is missing or unreadable — and the only
thing that separates two documents that both exist and both disagree.
"""

from decimal import Decimal

import pytest

from apps.compliance.models import ConsistencyCheckType, DocumentConsistencyCheck
from apps.compliance.services.consistency import (
    consistency_report,
    ensure_consistency_checks,
    evaluate_fields,
    field_values,
    parse_number,
    run_consistency_checks,
)
from apps.documents.models import ExtractionRun
from apps.documents.tests.support import create_document
from apps.shipments.models import Shipment


@pytest.fixture
def shipment(db, django_user_model):
    user = django_user_model.objects.create_user(username="consistency-clerk", password="x")
    return Shipment.objects.create(
        reference="SHP-CONSISTENCY-001",
        importer_name="Nairobi Retail Ltd",
        created_by=user,
    )


def _run(shipment, document_type, values, extractor="fallback") -> ExtractionRun:
    document = create_document(shipment, document_type, values, extractor_used=extractor)
    return document.extraction_runs.order_by("-pk").first()


def _by_field(findings):
    return {(finding.check_type, finding.field_name): finding for finding in findings}


def test_parse_number_accepts_units_and_thousands_separators():
    assert parse_number("1,200.50") == Decimal("1200.50")
    assert parse_number("1200 kg") == Decimal("1200")
    assert parse_number("USD 250") == Decimal("250")
    assert parse_number("ten") is None
    assert parse_number("") is None


def test_field_values_unwraps_shapes_and_drops_blanks():
    document = type("Document", (), {"fields": {}})()
    assert field_values(document) == {}
    document.fields = {
        "value": {"value": "100.00", "confidence": 0.9},
        "quantity": "10",
        "weight": {"value": None},
        "currency": {"value": "  "},
    }
    assert field_values(document) == {"value": "100.00", "quantity": "10"}


def test_arithmetic_passes_when_quantity_times_price_matches_the_total():
    checks = _by_field(
        evaluate_fields({"quantity": "10", "unit_price": "12.50", "value": "125.00"})
    )

    check = checks[(ConsistencyCheckType.ARITHMETIC.value, "value")]
    assert check.passed is True
    assert "10 x 12.50 = 125.00" in check.message


def test_arithmetic_failure_cites_both_numbers():
    checks = _by_field(
        evaluate_fields({"quantity": "10", "unit_price": "12.50", "value": "100.00"})
    )

    check = checks[(ConsistencyCheckType.ARITHMETIC.value, "value")]
    assert check.passed is False
    assert "125.00" in check.message and "100.00" in check.message


def test_arithmetic_tolerates_a_cent_of_rounding():
    checks = _by_field(evaluate_fields({"quantity": "3", "unit_price": "33.33", "value": "100.00"}))

    assert checks[(ConsistencyCheckType.ARITHMETIC.value, "value")].passed is True


def test_net_weight_above_gross_fails():
    checks = _by_field(evaluate_fields({"weight": "100", "weight_net": "120"}))

    check = checks[(ConsistencyCheckType.ARITHMETIC.value, "weight")]
    assert check.passed is False
    assert "Net weight 120 exceeds gross weight 100" in check.message


@pytest.mark.parametrize(
    ("values", "field_name"),
    [
        ({"hs_code": "8471"}, "hs_code"),
        ({"currency": "US DOLLARS"}, "currency"),
        ({"incoterm": "C&F"}, "incoterm"),
        ({"weight": "0"}, "weight"),
        ({"quantity": "10.5"}, "quantity"),
        ({"value": "-5"}, "value"),
        ({"weight_unit": "STONE"}, "weight_unit"),
    ],
)
def test_plausibility_bounds_catch_impossible_values(values, field_name):
    checks = _by_field(evaluate_fields(values))

    check = checks[(ConsistencyCheckType.PLAUSIBILITY.value, field_name)]
    assert check.passed is False


def test_plausible_values_pass_and_absent_fields_are_not_accused():
    checks = _by_field(
        evaluate_fields(
            {
                "hs_code": "8471500000",
                "currency": "USD",
                "incoterm": "CIF",
                "weight": "100",
                "quantity": "10",
                "value": "100.00",
                "weight_unit": "kg",
            }
        )
    )

    assert checks, "the check should report what it examined"
    assert all(check.passed for check in checks.values())
    # A field the document does not state is the cross-document checker's
    # finding, not a reason to call this document inconsistent.
    assert not any(key[1] == "freight_amount" for key in checks)


@pytest.mark.django_db
def test_running_checks_twice_updates_instead_of_duplicating(shipment):
    run = _run(
        shipment,
        "commercial_invoice",
        {"quantity": "10", "value": "100.00", "hs_code": "8471"},
    )

    first = run_consistency_checks(run)
    assert DocumentConsistencyCheck.objects.filter(extraction_run=run).count() == len(first)
    failures = [check for check in first if not check.passed]
    assert {check.field_name for check in failures} == {"hs_code"}

    # The extractor is re-run, the code is valid now, and the stale verdict goes.
    run.fields = {"hs_code": {"value": "8471500000"}}
    run.save(update_fields=["fields"])
    second = run_consistency_checks(run)

    assert DocumentConsistencyCheck.objects.filter(extraction_run=run).count() == len(second)
    assert all(check.passed for check in second)


@pytest.mark.django_db
def test_report_computes_lazily_for_documents_that_predate_the_model(shipment):
    run = _run(shipment, "commercial_invoice", {"hs_code": "8471", "currency": "XYZ"})
    assert not DocumentConsistencyCheck.objects.filter(extraction_run=run).exists()

    report = consistency_report(run)

    assert report["checked"] == 2
    assert report["failed"] == 2
    assert len(report["failures"]) == 2
    assert DocumentConsistencyCheck.objects.filter(extraction_run=run).count() == 2
    assert ensure_consistency_checks(run) == list(run.consistency_checks.all())
    assert ensure_consistency_checks(None) == []


@pytest.mark.django_db
def test_report_orders_checks_and_counts_only_failures(shipment):
    run = _run(
        shipment,
        "commercial_invoice",
        {"quantity": "10", "unit_price": "12.50", "value": "100.00", "currency": "USD"},
    )

    report = consistency_report(run)

    types = [check["check_type"] for check in report["checks"]]
    assert types == sorted(types), "ordering must be deterministic"
    assert report["failed"] == 1
    assert "125.00" in report["failures"][0]
