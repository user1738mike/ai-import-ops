"""Internal checks on a single extracted document.

A cross-document finding says two documents disagree. That is not the same as
saying which one is wrong: one invoice can be internally consistent and the other
can fail its own arithmetic. These checks are the second kind of evidence, and
they are deliberately narrow — arithmetic that must balance (a line total against
quantity and unit price, net weight against gross) and plausibility bounds that a
real trade document cannot break (a zero weight, a currency that does not exist,
an HS code that is not a tariff line).

Everything here is a function of one ``ExtractionRun``. Nothing is inferred from
the other documents, nothing is guessed, and a check whose inputs are absent is
simply not reported — a missing field is the cross-document checker's finding, not
a reason to accuse the document of being inconsistent.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from apps.compliance.models import ConsistencyCheckType, DocumentConsistencyCheck
from apps.compliance.services.recommendations import KNOWN_CURRENCIES, KNOWN_INCOTERMS
from apps.documents.models import ExtractionRun

#: Documents are typed by hand or read by OCR; a cent of rounding is not a fault.
MONEY_TOLERANCE = Decimal("0.01")

#: A seaborne consignment heavier than this is a data-entry error, not a cargo.
MAX_WEIGHT_KG = Decimal("200000")

KNOWN_WEIGHT_UNITS = frozenset({"KG", "LB", "MT", "G"})

_TEN_DIGIT_HS = re.compile(r"^\d{10}$")
#: The number inside a field that may carry a currency or a unit ("USD 250", "1200 kg").
_NUMBER = re.compile(r"-?[0-9][0-9.,]*")


@dataclass(frozen=True)
class ConsistencyFinding:
    """The verdict of one internal check."""

    check_type: str
    field_name: str
    passed: bool
    message: str

    def as_payload(self) -> dict[str, object]:
        return {
            "check_type": self.check_type,
            "field_name": self.field_name,
            "passed": self.passed,
            "message": self.message,
        }


def field_values(run: ExtractionRun) -> dict[str, str]:
    """The run's field values as strings, whatever shape the run stored them in."""
    values: dict[str, str] = {}
    fields = run.fields if isinstance(run.fields, dict) else {}
    for name, field in fields.items():
        if isinstance(field, dict):
            value = field.get("value")
        else:
            value = field
        if value is None:
            continue
        text = str(value).strip()
        if text:
            values[str(name)] = text
    return values


def parse_number(raw: object) -> Decimal | None:
    """Parse ``1,200.00``, ``1200 kg`` or ``USD 250`` into a Decimal."""
    match = _NUMBER.search(str(raw).strip().replace(" ", ""))
    if match is None:
        return None
    try:
        return Decimal(match.group(0).replace(",", ""))
    except InvalidOperation:
        return None


def _money(value: Decimal) -> str:
    """Amounts keep their cents: 125 and 125.00 are not the same claim."""
    return f"{value.quantize(Decimal('0.01')):.2f}"


def _fmt(value: Decimal) -> str:
    """Quantities and weights drop a trailing .00; they are counted, not billed."""
    quantized = value.quantize(Decimal("0.01"))
    if quantized == quantized.to_integral_value():
        return f"{quantized:.0f}"
    return f"{quantized:.2f}"


def _arithmetic(values: dict[str, str]) -> list[ConsistencyFinding]:
    findings: list[ConsistencyFinding] = []

    quantity = parse_number(values.get("quantity")) if "quantity" in values else None
    unit_price = parse_number(values.get("unit_price")) if "unit_price" in values else None
    total = parse_number(values.get("value")) if "value" in values else None
    if quantity is not None and unit_price is not None and total is not None:
        expected = quantity * unit_price
        difference = abs(expected - total)
        passed = difference <= MONEY_TOLERANCE
        findings.append(
            ConsistencyFinding(
                check_type=ConsistencyCheckType.ARITHMETIC.value,
                field_name="value",
                passed=passed,
                message=(
                    f"{_fmt(quantity)} x {_money(unit_price)} = {_money(expected)} matches "
                    f"the total ({_money(total)})."
                    if passed
                    else (
                        f"{_fmt(quantity)} x {_money(unit_price)} = {_money(expected)}, but "
                        f"the total reads {_money(total)}."
                    )
                ),
            )
        )

    net = parse_number(values.get("weight_net")) if "weight_net" in values else None
    gross = parse_number(values.get("weight")) if "weight" in values else None
    if net is not None and gross is not None:
        passed = net <= gross
        findings.append(
            ConsistencyFinding(
                check_type=ConsistencyCheckType.ARITHMETIC.value,
                field_name="weight",
                passed=passed,
                message=(
                    f"Net weight {_fmt(net)} does not exceed gross {_fmt(gross)}."
                    if passed
                    else f"Net weight {_fmt(net)} exceeds gross weight {_fmt(gross)}."
                ),
            )
        )

    return findings


def _plausibility(values: dict[str, str]) -> list[ConsistencyFinding]:
    findings: list[ConsistencyFinding] = []

    def add(field_name: str, passed: bool, message: str) -> None:
        findings.append(
            ConsistencyFinding(
                check_type=ConsistencyCheckType.PLAUSIBILITY.value,
                field_name=field_name,
                passed=passed,
                message=message,
            )
        )

    if "quantity" in values:
        quantity = parse_number(values["quantity"])
        if quantity is None:
            add("quantity", False, f"Quantity {values['quantity']!r} is not a number.")
        else:
            whole = quantity == quantity.to_integral_value()
            add(
                "quantity",
                quantity > 0 and whole,
                (
                    f"Quantity {values['quantity']} is a positive whole number."
                    if quantity > 0 and whole
                    else f"Quantity {values['quantity']} is not a positive whole number."
                ),
            )

    if "value" in values:
        total = parse_number(values["value"])
        add(
            "value",
            total is not None and total > 0,
            (
                f"Total {values['value']} is positive."
                if total is not None and total > 0
                else f"Total {values['value']!r} is not a positive amount."
            ),
        )

    if "weight" in values:
        weight = parse_number(values["weight"])
        plausible = weight is not None and Decimal("0") < weight <= MAX_WEIGHT_KG
        add(
            "weight",
            plausible,
            (
                f"Gross weight {values['weight']} kg is within a plausible range."
                if plausible
                else f"Gross weight {values['weight']!r} is outside a plausible range."
            ),
        )

    if "weight_unit" in values:
        unit = str(values["weight_unit"]).strip().upper()
        add(
            "weight_unit",
            unit in KNOWN_WEIGHT_UNITS,
            (
                f"Weight unit {unit} is a known unit."
                if unit in KNOWN_WEIGHT_UNITS
                else f"Weight unit {unit!r} is not one of KG, LB, MT, G."
            ),
        )

    if "hs_code" in values:
        code = str(values["hs_code"]).strip()
        add(
            "hs_code",
            bool(_TEN_DIGIT_HS.match(code)),
            (
                f"HS code {code} is a full ten-digit tariff line."
                if _TEN_DIGIT_HS.match(code)
                else f"HS code {code!r} is not a full ten-digit tariff line."
            ),
        )

    if "currency" in values:
        currency = str(values["currency"]).strip().upper()
        add(
            "currency",
            currency in KNOWN_CURRENCIES,
            (
                f"Currency {currency} is an ISO 4217 code."
                if currency in KNOWN_CURRENCIES
                else f"Currency {currency!r} is not a known ISO 4217 code."
            ),
        )

    if "incoterm" in values:
        incoterm = str(values["incoterm"]).strip().upper()
        add(
            "incoterm",
            incoterm in KNOWN_INCOTERMS,
            (
                f"Incoterm {incoterm} is an Incoterms 2020 code."
                if incoterm in KNOWN_INCOTERMS
                else f"Incoterm {incoterm!r} is not an Incoterms 2020 code."
            ),
        )

    return findings


def evaluate_fields(values: dict[str, str]) -> list[ConsistencyFinding]:
    """Every internal check that applies to these field values."""
    return [*_arithmetic(values), *_plausibility(values)]


def run_consistency_checks(run: ExtractionRun) -> list[DocumentConsistencyCheck]:
    """Compute the checks for one run and store them, replacing stale verdicts.

    Idempotent: a re-run of the same extraction updates the rows in place, so a
    document opened twice does not accumulate a second opinion.
    """
    findings = evaluate_fields(field_values(run))
    stored: list[DocumentConsistencyCheck] = []
    seen: set[tuple[str, str]] = set()
    for finding in findings:
        key = (finding.check_type, finding.field_name)
        seen.add(key)
        check, _created = DocumentConsistencyCheck.objects.update_or_create(
            extraction_run=run,
            check_type=finding.check_type,
            field_name=finding.field_name,
            defaults={"passed": finding.passed, "message": finding.message},
        )
        stored.append(check)
    # A verdict whose inputs disappeared must not linger.
    for check in list(run.consistency_checks.all()):
        if (check.check_type, check.field_name) not in seen:
            check.delete()
    return stored


def ensure_consistency_checks(run: ExtractionRun | None) -> list[DocumentConsistencyCheck]:
    """Checks for a run, computed on first read (documents predate this model)."""
    if run is None:
        return []
    existing = list(run.consistency_checks.all())
    if existing:
        return existing
    return run_consistency_checks(run)


def consistency_report(run: ExtractionRun | None) -> dict[str, object]:
    """What the copilot needs to know about one document's internal health."""
    checks = ensure_consistency_checks(run)
    failures = [check for check in checks if not check.passed]
    return {
        "checks": [
            {
                "check_type": check.check_type,
                "field_name": check.field_name,
                "passed": check.passed,
                "message": check.message,
            }
            for check in checks
        ],
        "checked": len(checks),
        "failed": len(failures),
        "failures": [check.message for check in failures],
    }
