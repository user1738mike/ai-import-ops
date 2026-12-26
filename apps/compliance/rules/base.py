"""Shared finding types, rule contracts, and the document bundle."""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from enum import Enum

from pydantic import BaseModel, ConfigDict, Field, model_validator

from apps.compliance.rules.weights import (
    WeightNormalizationError,
    document_weight_kg,
    format_kg,
    weights_match,
)
from apps.documents.schemas import AirwayBill, BillOfLading, CommercialInvoice, PackingList
from apps.documents.taxonomy import CANONICAL_DOCUMENT_TYPES, LEGACY_DOCUMENT_ALIASES
from apps.shipments.schemas import Shipment

# The fields each canonical document is expected to carry. Every rule's
# required_in set must be a subset of a document that lists its field.
DOCUMENT_FIELD_MAP: dict[str, tuple[str, ...]] = {
    "commercial_invoice": (
        "hs_code",
        "product_name",
        "quantity",
        "unit_price",
        "value",
        "currency",
        "weight",
        "weight_unit",
        "freight_amount",
        "shipper_name",
        "consignee_name",
    ),
    "packing_list": (
        "hs_code",
        "product_name",
        "quantity",
        "weight",
        "weight_unit",
        "package_count",
    ),
    "bill_of_lading": (
        "product_name",
        "weight",
        "weight_unit",
        "container_number",
        "shipper_name",
        "consignee_name",
    ),
    "airway_bill": (
        "product_name",
        "weight",
        "weight_unit",
        "shipper_name",
        "consignee_name",
    ),
    "export_declaration": (
        "hs_code",
        "product_name",
        "quantity",
        "weight",
        "weight_unit",
        "value",
        "currency",
    ),
    "certificate_of_origin": (
        "hs_code",
        "product_name",
        "origin_country",
    ),
    "insurance_certificate": (
        "insured_value",
        "currency",
    ),
    "idf_permit": (
        "idf_number",
        "importer_name",
    ),
    "freight_invoice": (
        "freight_amount",
        "currency",
        "prepaid_or_collect",
    ),
}

# Ordering follows the taxonomy so the majority-reference tie-break is stable.
assert (
    tuple(DOCUMENT_FIELD_MAP) == CANONICAL_DOCUMENT_TYPES
), "DOCUMENT_FIELD_MAP must follow the canonical document taxonomy"

DOCUMENT_KEYS = CANONICAL_DOCUMENT_TYPES

# Legacy spellings still accepted at the engine boundary. A packing list is a
# packing list: it is never merged into an export declaration.
DOCUMENT_KEY_ALIASES = LEGACY_DOCUMENT_ALIASES

WEIGHT_FIELD = "weight"


class Severity(str, Enum):
    ERROR = "error"
    WARNING = "warning"


class FindingCode(str, Enum):
    MISSING_DOCUMENT = "missing_document"
    MISSING_FIELD = "missing_field"
    MISMATCH = "mismatch"
    MISSING_TRANSPORT_DOCUMENT = "missing_transport_document"
    DECLARED_VALUE_MISMATCH = "declared_value_mismatch"
    DECLARED_CURRENCY_MISMATCH = "declared_currency_mismatch"
    GROSS_WEIGHT_MISMATCH = "gross_weight_mismatch"
    PACKAGE_COUNT_MISMATCH = "package_count_mismatch"
    INCOTERM_MISMATCH = "incoterm_mismatch"
    HS_CODE_INVALID = "hs_code_invalid"
    INVOICE_REFERENCE_MISSING = "invoice_reference_missing"
    FIELD_MISSING = "field_missing"
    FIELD_MISMATCH = "field_mismatch"
    MISSING_WEIGHT_UNIT = "missing_weight_unit"


class Finding(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    code: FindingCode
    severity: Severity
    message: str = Field(min_length=1)
    documents: list[str] = Field(default_factory=list)


class ReconciliationReport(BaseModel):
    findings: list[Finding] = Field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not any(finding.severity is Severity.ERROR for finding in self.findings)

    def codes(self) -> set[str]:
        return {finding.code.value for finding in self.findings}


class DocumentBundle(BaseModel):
    """One shipment's declared documents, ready for reconciliation."""

    shipment: Shipment
    invoice: CommercialInvoice | None = None
    packing_list: PackingList | None = None
    transport_documents: list[BillOfLading | AirwayBill] = Field(default_factory=list)


class ComplianceRule(ABC):
    """Abstract deterministic rule: a bundle in, findings out."""

    name: str = "rule"
    effective_from: date

    @abstractmethod
    def check(self, bundle: DocumentBundle) -> list[Finding]:
        """Return every finding this rule produces for the bundle."""


def evaluate(rules: tuple[ComplianceRule, ...], bundle: DocumentBundle) -> ReconciliationReport:
    """Run every bundle rule and collect its findings into one report."""
    findings: list[Finding] = []
    for rule in rules:
        findings.extend(rule.check(bundle))
    return ReconciliationReport(findings=findings)


class ComparisonType(str, Enum):
    EXACT = "exact"
    NORMALIZED = "normalized"
    NUMERIC_TOLERANCE = "numeric_tolerance"


@dataclass(frozen=True)
class FieldRule:
    """Immutable declarative field rule published as part of a rule set."""

    field_name: str
    comparison: str
    required_in: tuple[str, ...]
    error_template: str
    tolerance: Decimal | None = None

    def __post_init__(self) -> None:
        if not self.field_name:
            raise ValueError("field_name must not be empty")
        if not self.required_in:
            raise ValueError("required_in must contain at least one document")
        if not self.error_template:
            raise ValueError("error_template must not be empty")
        if self.comparison not in {
            "exact",
            "normalized",
            "normalized_upper",
            "numeric_exact",
            "numeric_tolerance",
        }:
            raise ValueError(f"unknown comparison: {self.comparison!r}")
        if self.comparison == "numeric_tolerance" and self.tolerance is None:
            raise ValueError("numeric_tolerance requires an explicit tolerance")
        if self.tolerance is not None and self.tolerance < 0:
            raise ValueError("tolerance must not be negative")
        object.__setattr__(self, "required_in", tuple(dict.fromkeys(self.required_in)))

    def to_cross_field_rule(self) -> CrossFieldRule:
        """Adapt this immutable field rule to the existing Pydantic engine."""
        comparison_map = {
            "exact": ComparisonType.EXACT,
            "normalized": ComparisonType.NORMALIZED,
            "normalized_upper": ComparisonType.NORMALIZED,
            "numeric_exact": ComparisonType.NUMERIC_TOLERANCE,
            "numeric_tolerance": ComparisonType.NUMERIC_TOLERANCE,
        }
        tolerance = self.tolerance
        if self.comparison == "numeric_exact":
            tolerance = Decimal("0")
        return CrossFieldRule(
            field_name=self.field_name,
            comparison_type=comparison_map[self.comparison],
            tolerance=tolerance,
            documents_required=list(self.required_in),
            error_message=self.error_template,
        )


@dataclass(frozen=True)
class RuleSet:
    """Immutable published collection of field rules."""

    version: str
    effective_from: date
    rules: tuple[FieldRule, ...]

    def __post_init__(self) -> None:
        if not self.version:
            raise ValueError("version must not be empty")
        object.__setattr__(self, "rules", tuple(self.rules))


class CrossFieldRule(BaseModel):
    """Declarative cross-document rule over extraction dictionaries.

    Carries configuration only: which field, how to compare it, which
    documents must carry it, and what to tell the user on mismatch.
    """

    model_config = ConfigDict(str_strip_whitespace=True)

    field_name: str = Field(min_length=1)
    comparison_type: ComparisonType = ComparisonType.EXACT
    tolerance: Decimal | None = None
    documents_required: list[str] = Field(min_length=1)
    error_message: str = Field(min_length=1)

    @model_validator(mode="after")
    def _tolerance_only_when_allowed(self) -> CrossFieldRule:
        if self.comparison_type is ComparisonType.NUMERIC_TOLERANCE:
            if self.tolerance is None:
                raise ValueError("numeric_tolerance requires an explicit tolerance")
            if self.tolerance < 0:
                raise ValueError("tolerance must not be negative")
        elif self.tolerance is not None:
            raise ValueError("tolerance is only valid with comparison_type numeric_tolerance")
        return self


def _normalize(value: str) -> str:
    return " ".join(value.split()).upper()


def _parse_number(raw: str) -> Decimal | None:
    try:
        return Decimal(raw.replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return None


def _canonical_documents(
    document_set: dict[str, dict[str, str]],
) -> dict[str, dict[str, str]]:
    """Apply legacy key aliases and drop documents outside the field map."""
    canonical: dict[str, dict[str, str]] = {}
    for key, fields in document_set.items():
        canonical_key = DOCUMENT_KEY_ALIASES.get(key, key)
        if canonical_key in DOCUMENT_FIELD_MAP:
            normalized_fields = dict(fields)
            if "shipper" in normalized_fields:
                normalized_fields.setdefault("shipper_name", normalized_fields["shipper"])
            if "consignee" in normalized_fields:
                normalized_fields.setdefault("consignee_name", normalized_fields["consignee"])
            canonical[canonical_key] = normalized_fields
    return canonical


def _majority_reference(values: dict[str, str]) -> str:
    """Pick the document whose value most documents agree with.

    Ties break to the earliest canonical document so the offender list
    names the odd document out rather than every value that differs from
    an arbitrary first document.
    """
    counts: dict[str, int] = {}
    for value in values.values():
        counts[value] = counts.get(value, 0) + 1
    best = max(counts.values())
    for document_key, value in values.items():
        if counts[value] == best:
            return document_key
    return next(iter(values))


def _weight_comparison(
    canonical: dict[str, dict[str, str]],
    present_documents: list[str],
) -> tuple[list[str], str, list[str]]:
    """Compare declared weights in kilograms.

    Returns the documents whose normalized weight diverges, a human-readable
    detail string, and the documents whose weight could not be normalized
    because no explicit unit was stated.
    """
    kg: dict[str, Decimal] = {}
    missing_units: list[str] = []
    for document_key in present_documents:
        try:
            kg[document_key] = document_weight_kg(canonical[document_key])
        except WeightNormalizationError:
            missing_units.append(document_key)

    comparable = [document_key for document_key in present_documents if document_key in kg]
    offenders: list[str] = []
    if len(comparable) >= 2:
        reference_key = _majority_reference({key: str(kg[key]) for key in comparable})
        offenders = [key for key in comparable if not weights_match(kg[key], kg[reference_key])]
    detail = ", ".join(f"{key}={format_kg(kg[key])}" for key in comparable)
    return offenders, detail or "no comparable weights", missing_units


def evaluate_cross_field_rules(
    document_set: dict[str, dict[str, str]], rules: list[CrossFieldRule]
) -> ReconciliationReport:
    """Apply declarative rules to per-document extraction dictionaries.

    A rule's field is compared across every ACD document that (a) is
    present in the set and (b) lists that field in DOCUMENT_FIELD_MAP:
    fields only one document carries are never cross-checked. A present
    participating document missing the field raises FIELD_MISSING;
    differing values raise FIELD_MISMATCH. Exact comparison is zero
    tolerance by construction: an 11-digit HS code against a 9-digit one
    is a mismatch, never a near miss.
    """
    canonical = _canonical_documents(document_set)
    findings: list[Finding] = []
    for rule in rules:
        present_documents = [
            key
            for key in rule.documents_required
            if key in canonical and rule.field_name in DOCUMENT_FIELD_MAP[key]
        ]
        if len(present_documents) < 2:
            # A field only one present document carries cannot be
            # cross-checked, and its presence is not the rules' business.
            continue

        values: dict[str, str] = {}
        missing_in: list[str] = []
        for document_key in present_documents:
            extracted = canonical.get(document_key) or {}
            raw = extracted.get(rule.field_name)
            if raw is None or str(raw).strip() == "":
                missing_in.append(document_key)
            else:
                values[document_key] = str(raw)

        if missing_in:
            findings.append(
                Finding(
                    code=FindingCode.FIELD_MISSING,
                    severity=Severity.ERROR,
                    message=(
                        f"{rule.error_message} "
                        f"(field {rule.field_name!r} missing from: "
                        f"{', '.join(missing_in)})"
                    ),
                    documents=missing_in,
                )
            )
            continue

        reference_document = _majority_reference(values)
        reference = values[reference_document]

        if rule.field_name == WEIGHT_FIELD:
            offenders, detail, missing_units = _weight_comparison(canonical, present_documents)
            if missing_units:
                findings.append(
                    Finding(
                        code=FindingCode.MISSING_WEIGHT_UNIT,
                        severity=Severity.ERROR,
                        message=(
                            "weights are compared in kilograms, so every document must "
                            "state an explicit unit; missing or not understood in: "
                            f"{', '.join(missing_units)}"
                        ),
                        documents=missing_units,
                    )
                )
        elif rule.comparison_type is ComparisonType.NUMERIC_TOLERANCE:
            parsed: dict[str, Decimal] = {}
            unparseable: list[str] = []
            for document_key, raw in values.items():
                number = _parse_number(raw)
                if number is None:
                    unparseable.append(document_key)
                else:
                    parsed[document_key] = number
            offenders: list[str] = []
            if unparseable:
                offenders = unparseable
            else:
                reference_number = parsed[reference_document]
                offenders = [
                    document_key
                    for document_key, number in parsed.items()
                    if abs(number - reference_number) > (rule.tolerance or Decimal("0"))
                ]
            detail = ", ".join(f"{key}={values[key]}" for key in present_documents)
        else:
            if rule.comparison_type is ComparisonType.NORMALIZED:
                matches = [_normalize(reference) == _normalize(value) for value in values.values()]
            else:
                if rule.field_name == "hs_code":
                    matches = [
                        re.fullmatch(r"\d{10}", value) is not None and reference == value
                        for value in values.values()
                    ]
                else:
                    matches = [reference == value for value in values.values()]
            offenders = [key for key, same in zip(values.keys(), matches, strict=True) if not same]
            detail = ", ".join(f"{key}={values[key]}" for key in present_documents)

        if offenders:
            findings.append(
                Finding(
                    code=FindingCode.FIELD_MISMATCH,
                    severity=Severity.ERROR,
                    message=(
                        f"{rule.error_message} "
                        f"(field {rule.field_name!r} differs across documents: {detail})"
                    ),
                    documents=offenders,
                )
            )
    return ReconciliationReport(findings=findings)
