"""Strongly-typed schemas for import paperwork.

Deterministic domain layer for document extraction results: pure Pydantic
models with Decimal precision rules, ISO/ACD validators, and field-level
source citations. No I/O, no AI calls, no persistence.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Precision limits (decimal places).
MONEY_MAX_DP = 2
UNIT_PRICE_MAX_DP = 4
WEIGHT_MAX_DP = 3
QTY_MAX_DP = 3
DIM_MAX_DP = 3
CBM_MAX_DP = 6

# Reconciliation tolerances.
LINE_TOTAL_TOLERANCE = Decimal("0.05")
INVOICE_TOTAL_TOLERANCE = Decimal("0.05")
WEIGHT_TOTAL_TOLERANCE = Decimal("0.005")
CBM_TOLERANCE = Decimal("0.0001")

# Kenya ACD requires the 10-digit HS code on every document line.
HS_CODE_PATTERN = r"^\d{10}$"
CURRENCY_PATTERN = r"^[A-Z]{3}$"

# Incoterms 2020 rules relevant to import freight.
INCOTERMS = frozenset({"EXW", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "FAS", "FOB", "CFR", "CIF"})


def normalize_incoterm(value: str) -> str:
    """Uppercase an Incoterm and reject unknown codes."""
    upper = value.upper()
    if upper not in INCOTERMS:
        raise ValueError(f"unknown Incoterm: {value!r}")
    return upper


_AWB_NUMBER_PATTERN = r"^\d{3}-?\d{8}$"
_CONTAINER_PATTERN = r"^[A-Z]{4}[0-9]{7}$"

# ISO 6346 letter values: 10..38 skipping 11, 22 and 33.
_LETTER_VALUES = dict(
    zip(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
        [
            10,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30,
            31,
            32,
            34,
            35,
            36,
            37,
            38,
        ],
        strict=False,
    )
)


class DocumentType(str, Enum):
    COMMERCIAL_INVOICE = "commercial_invoice"
    PACKING_LIST = "packing_list"
    BILL_OF_LADING = "bill_of_lading"
    AIRWAY_BILL = "airway_bill"
    CERTIFICATE_OF_ORIGIN = "certificate_of_origin"
    INSURANCE_CERTIFICATE = "insurance_certificate"
    IDF_PERMIT = "idf_permit"


class VerificationStatus(str, Enum):
    UNCONFIRMED = "unconfirmed"
    CONFIRMED = "confirmed"
    OVERRIDDEN = "overridden"


class BoundingBox(BaseModel):
    """Page-space rectangle in PDF points."""

    x0: Decimal = Field(ge=0)
    y0: Decimal = Field(ge=0)
    x1: Decimal = Field(gt=0)
    y1: Decimal = Field(gt=0)

    @model_validator(mode="after")
    def _coordinates_ordered(self) -> Self:
        if self.x1 <= self.x0 or self.y1 <= self.y0:
            raise ValueError("bounding box must have positive width and height")
        return self


class SourceCitation(BaseModel):
    """Field-level provenance for one extracted value."""

    model_config = ConfigDict(str_strip_whitespace=True)

    document_id: str = Field(min_length=1)
    page: int = Field(ge=1)
    confidence: Decimal = Field(ge=0, le=1)
    bounding_box: BoundingBox | None = None


class SourcedModel(BaseModel):
    """Base for extracted models: attaches citations keyed by field name."""

    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)

    citations: dict[str, SourceCitation] = Field(default_factory=dict)

    def citation_for(self, field_name: str) -> SourceCitation | None:
        return self.citations.get(field_name)


class Party(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1)
    address: str | None = None
    tax_id: str | None = None
    country: str | None = None


def _check_dp(value: Decimal, max_dp: int, field_name: str) -> Decimal:
    if value.as_tuple().exponent < -max_dp:
        raise ValueError(f"{field_name} has more than {max_dp} decimal places: {value}")
    return value


def container_check_digit(first_ten: str) -> int:
    """ISO 6346 check digit for the first 10 characters of a container number."""
    digits = [_LETTER_VALUES[ch] for ch in first_ten[:4]]
    digits += [int(ch) for ch in first_ten[4:10]]
    total = sum(digit * (2**position) for position, digit in enumerate(digits))
    return (total % 11) % 10


def validate_container_number(number: str) -> str:
    """Validate a container number: owner code, category letter, checksum."""
    if not re.match(_CONTAINER_PATTERN, number):
        raise ValueError(f"container number has the wrong format: {number!r}")
    if number[3] not in "UJZ":
        raise ValueError(f"container number category letter must be U, J or Z: {number!r}")
    if int(number[10]) != container_check_digit(number[:10]):
        raise ValueError(f"container number checksum mismatch: {number!r}")
    return number


class Dimensions(BaseModel):
    length: Decimal = Field(gt=0)
    width: Decimal = Field(gt=0)
    height: Decimal = Field(gt=0)


class CommercialInvoiceLine(SourcedModel):
    line_number: int = Field(ge=1)
    product_name: str = Field(min_length=1)
    hs_code: str = Field(pattern=HS_CODE_PATTERN)
    quantity: Decimal = Field(gt=0)
    unit: str = Field(min_length=1)
    unit_price: Decimal = Field(ge=0)
    line_total: Decimal = Field(ge=0)

    @field_validator("quantity")
    @classmethod
    def _quantity_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, QTY_MAX_DP, "quantity")

    @field_validator("unit_price")
    @classmethod
    def _unit_price_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, UNIT_PRICE_MAX_DP, "unit_price")

    @field_validator("line_total")
    @classmethod
    def _line_total_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, MONEY_MAX_DP, "line_total")

    @model_validator(mode="after")
    def _line_reconciles(self) -> Self:
        computed = self.quantity * self.unit_price
        if abs(computed - self.line_total) > LINE_TOTAL_TOLERANCE:
            raise ValueError(
                f"line {self.line_number}: quantity x unit price "
                f"({computed}) does not match line total ({self.line_total})"
            )
        return self


class CommercialInvoice(SourcedModel):
    invoice_number: str = Field(min_length=1)
    issue_date: date
    currency: str = Field(pattern=CURRENCY_PATTERN)
    incoterm: str | None = None
    seller: Party
    buyer: Party
    lines: list[CommercialInvoiceLine] = Field(min_length=1)
    subtotal: Decimal = Field(ge=0)
    freight: Decimal = Field(ge=0, default=Decimal("0"))
    insurance: Decimal = Field(ge=0, default=Decimal("0"))
    other_charges: Decimal = Field(ge=0, default=Decimal("0"))
    total: Decimal = Field(ge=0)

    @field_validator("incoterm")
    @classmethod
    def _incoterm_known(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return normalize_incoterm(value)

    @field_validator("subtotal", "freight", "insurance", "other_charges", "total")
    @classmethod
    def _money_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, MONEY_MAX_DP, "money amount")

    @model_validator(mode="after")
    def _invoice_reconciles(self) -> Self:
        line_numbers = [line.line_number for line in self.lines]
        if len(set(line_numbers)) != len(line_numbers):
            raise ValueError("invoice line numbers must be unique")
        computed_subtotal = sum((line.line_total for line in self.lines), Decimal("0"))
        if abs(computed_subtotal - self.subtotal) > INVOICE_TOTAL_TOLERANCE:
            raise ValueError(
                f"subtotal ({self.subtotal}) does not match the sum of "
                f"line totals ({computed_subtotal})"
            )
        computed_total = self.subtotal + self.freight + self.insurance + self.other_charges
        if abs(computed_total - self.total) > INVOICE_TOTAL_TOLERANCE:
            raise ValueError(
                f"total ({self.total}) does not match subtotal plus freight, "
                f"insurance and other charges ({computed_total})"
            )
        return self


class PackingListItem(SourcedModel):
    marks_and_numbers: str | None = None
    package_count: int = Field(ge=1)
    net_weight: Decimal = Field(gt=0)
    gross_weight: Decimal = Field(gt=0)
    dimensions: Dimensions | None = None
    cbm: Decimal | None = Field(default=None, ge=0)

    @field_validator("net_weight", "gross_weight")
    @classmethod
    def _weight_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, WEIGHT_MAX_DP, "weight")

    @field_validator("cbm")
    @classmethod
    def _cbm_dp(cls, value: Decimal | None) -> Decimal | None:
        if value is None:
            return value
        return _check_dp(value, CBM_MAX_DP, "cbm")

    @model_validator(mode="after")
    def _weights_consistent(self) -> Self:
        if self.gross_weight < self.net_weight:
            raise ValueError(
                f"gross weight ({self.gross_weight}) is below net weight " f"({self.net_weight})"
            )
        if self.dimensions is not None and self.cbm is not None:
            volume_cm3 = self.dimensions.length * self.dimensions.width * self.dimensions.height
            computed_cbm = volume_cm3 / Decimal(1_000_000)
            if abs(computed_cbm - self.cbm) > CBM_TOLERANCE:
                raise ValueError(f"cbm ({self.cbm}) does not match dimensions ({computed_cbm})")
        return self


class PackingList(SourcedModel):
    packing_list_number: str = Field(min_length=1)
    referenced_invoice_numbers: list[str] = Field(default_factory=list)
    items: list[PackingListItem] = Field(min_length=1)
    total_packages: int = Field(ge=1)
    total_net_weight: Decimal = Field(gt=0)
    total_gross_weight: Decimal = Field(gt=0)
    total_cbm: Decimal | None = Field(default=None, ge=0)

    @field_validator("total_net_weight", "total_gross_weight")
    @classmethod
    def _total_weight_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, WEIGHT_MAX_DP, "total weight")

    @field_validator("total_cbm")
    @classmethod
    def _total_cbm_dp(cls, value: Decimal | None) -> Decimal | None:
        if value is None:
            return value
        return _check_dp(value, CBM_MAX_DP, "total cbm")

    @model_validator(mode="after")
    def _packing_reconciles(self) -> Self:
        packages = sum(item.package_count for item in self.items)
        if packages != self.total_packages:
            raise ValueError(
                f"total packages ({self.total_packages}) does not match the "
                f"sum of item packages ({packages})"
            )
        net = sum((item.net_weight for item in self.items), Decimal("0"))
        gross = sum((item.gross_weight for item in self.items), Decimal("0"))
        if abs(net - self.total_net_weight) > WEIGHT_TOTAL_TOLERANCE:
            raise ValueError(
                f"total net weight ({self.total_net_weight}) does not match "
                f"the sum of item net weights ({net})"
            )
        if abs(gross - self.total_gross_weight) > WEIGHT_TOTAL_TOLERANCE:
            raise ValueError(
                f"total gross weight ({self.total_gross_weight}) does not match "
                f"the sum of item gross weights ({gross})"
            )
        if self.total_cbm is not None:
            cbm_items = [item.cbm for item in self.items if item.cbm is not None]
            if cbm_items:
                cbm = sum(cbm_items, Decimal("0"))
                if abs(cbm - self.total_cbm) > CBM_TOLERANCE:
                    raise ValueError(
                        f"total cbm ({self.total_cbm}) does not match the sum "
                        f"of item cbm values ({cbm})"
                    )
        return self


class TransportDocument(SourcedModel):
    """Shared shape for bills of lading and airway bills."""

    document_number: str = Field(min_length=1)
    shipper: Party
    consignee: Party
    notify_party: Party | None = None
    declared_gross_weight: Decimal = Field(gt=0)
    declared_package_count: int = Field(ge=1)
    issue_date: date

    @field_validator("declared_gross_weight")
    @classmethod
    def _declared_weight_dp(cls, value: Decimal) -> Decimal:
        return _check_dp(value, WEIGHT_MAX_DP, "declared gross weight")


class BillOfLading(TransportDocument):
    document_type: DocumentType = DocumentType.BILL_OF_LADING
    port_of_loading: str | None = None
    port_of_discharge: str | None = None
    vessel_name: str | None = None
    incoterm: str | None = None
    containers: list[str] = Field(min_length=1)

    @field_validator("incoterm")
    @classmethod
    def _incoterm_known(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return normalize_incoterm(value)

    @field_validator("containers")
    @classmethod
    def _containers_valid(cls, value: list[str]) -> list[str]:
        return [validate_container_number(number) for number in value]


class AirwayBill(TransportDocument):
    document_type: DocumentType = DocumentType.AIRWAY_BILL
    flight_number: str | None = None

    @field_validator("document_number")
    @classmethod
    def _awb_number_format(cls, value: str) -> str:
        if not re.match(_AWB_NUMBER_PATTERN, value):
            raise ValueError(f"airway bill number has the wrong format: {value!r}")
        return value


class ShipmentDocumentField(BaseModel):
    """Extracted field value, source evidence, and review audit metadata."""

    value: str | Decimal | int | bool | None = None
    source_snippet: str | None = None
    page_number: int | None = Field(default=None, ge=1)
    confidence_score: Decimal | None = Field(default=None, ge=0, le=1)
    bounding_box: BoundingBox | None = None
    verification_status: VerificationStatus = VerificationStatus.UNCONFIRMED
    verified_by: str | None = None
    verified_at: datetime | None = None
    override_reason: str | None = None

    @model_validator(mode="after")
    def _verification_audit_complete(self) -> Self:
        if self.verification_status is VerificationStatus.UNCONFIRMED:
            return self
        if not self.verified_by or self.verified_at is None:
            raise ValueError("confirmed fields require a user and timestamp")
        if (
            self.verification_status is VerificationStatus.OVERRIDDEN
            and not (self.override_reason and self.override_reason.strip())
        ):
            raise ValueError("overridden fields require a reason")
        return self


class ShipmentDocument(BaseModel):
    """A shipment document and its extracted, source-grounded field data."""

    document_id: str = Field(min_length=1)
    document_type: DocumentType
    original_filename: str = Field(min_length=1)
    file_hash: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{64}$")
    uploaded_at: datetime
    extracted_fields: dict[str, ShipmentDocumentField] = Field(default_factory=dict)
