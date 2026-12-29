"""KRA submission pre-flight: eight deterministic checks over a packet.

A pre-flight is the last look before an entry is lodged, so every check answers
one question with facts already on file and nothing else:

1. **HS code in the CET** — every valued tariff line carries the ten digits the
   ACD requires, and its six-digit subheading exists in the vendored EAC CET
   nomenclature (`apps/landed_cost`).
2. **Description** — the line's description is written in English (the officer at
   the counter reads English) and shares a word with its tariff line, heading or
   chapter.
3. **IDF number** — the IDF/permit document carries a number of the shape the
   extractor already recognises (an `IDF` prefix plus a number).
4. **Container numbers** — every container on the bill of lading passes the
   ISO 6346 check digit, using the validator the document schema uses.
5. **B/L number** — the bill of lading number has the structural shape an ocean
   bill takes, and the carrier named by its SCAC prefix is reported when the
   carrier table knows it.
6. **Customs value** — the invoice total, freight and insurance reconcile to the
   customs value the saved valuation declares.
7. **Value band** — a line's unit FOB sits inside the band of comparable lines
   (same HS code, same origin, same currency) already valued in this workspace.
   A band needs three prior lines; below that there is no band, only an info row.
8. **Importer PIN** — the importer client on the file is active, its PIN has the
   KRA shape, and it names the consignee on the file.

Three rules shape the whole module:

* **A check that cannot run is a blocker, not a pass.** No valuation means no HS
  code was checked, so a missing valuation blocks rather than clearing. A
  pre-flight may never say "clear" about a fact nobody looked at.
* **No estimates.** Rates, bands and formats come from data or configuration in
  the repository. The carrier table names carriers; it does not invent
  per-carrier number formats, because KRA's officer would have to accept them.
* **Warnings are judgements, blockers are facts.** A description that shares no
  word with its tariff line is a warning — the merchandise may still be right.
  An ISO 6346 checksum failure is a blocker — the number is wrong.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from statistics import median

from django.utils import timezone

from apps.documents.models import Document
from apps.documents.schemas import validate_container_number
from apps.documents.services.field_state import DocumentFieldState, document_field_state
from apps.landed_cost.calculators.cet_rates import configured_duty_rate
from apps.landed_cost.calculators.hs_lookup import lookup_hs6_or_none, tariff_context
from apps.landed_cost.calculators.landed_cost import (
    TOTAL_INCLUDES_FREIGHT_AND_INSURANCE,
    cif_value_for,
)
from apps.landed_cost.models import LandedCostValuation, ValuationLine
from apps.shipments.models import PreflightRun, PreflightStatus, Shipment

PREFLIGHT_RULES_VERSION = "kra_preflight_v1"

# Money in this system is stored to the cent; a cent of rounding is not a
# declaration error.
VALUE_TOLERANCE = Decimal("0.05")
# A band made of fewer than three comparable lines is a guess wearing a number.
MIN_HISTORY_LINES = 3
# Three median absolute deviations is the usual robust-outlier fence; the floor
# stops a perfectly tight history from flagging every ordinary price change.
HISTORY_MAD_FACTOR = Decimal("3")
HISTORY_FLOOR_FRACTION = Decimal("0.25")

KRA_PIN_PATTERN = re.compile(r"^[A-Z][0-9]{9}[A-Z]$")
# The shape the extractor already reads: an IDF prefix, a separator, a number.
IDF_NUMBER_PATTERN = re.compile(r"^IDF[\s:\-/]?[A-Z0-9][A-Z0-9\-/]{5,29}$", re.IGNORECASE)
# What is true of every ocean bill of lading number: five to thirty characters of
# upper-case letters, digits and separators, and at least three digits.
BL_NUMBER_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9\-/ ]{4,29}$")
BL_NUMBER_MIN_DIGITS = 3
CONTAINER_SPLIT = re.compile(r"[,;/\s]+")
HS_CODE_PATTERN = re.compile(r"^[0-9]{10}$")

# SCAC prefixes of the carriers this terminal's clients ship with. The table is
# for naming, not for formatting: a carrier absent from it is reported as
# unlisted and still passes the structural check. Add a row when a client's
# carrier joins; there is no rule to invent for it.
CARRIER_SCAC: dict[str, str] = {
    "MAEU": "Maersk",
    "MSCU": "MSC",
    "CMDU": "CMA CGM",
    "ONEY": "Ocean Network Express",
    "HLCU": "Hapag-Lloyd",
    "COSU": "COSCO",
    "EGLV": "Evergreen",
    "OOLU": "OOCL",
}

# Words that carry no product meaning in a tariff description.
STOPWORDS = frozenset(
    {
        "and",
        "the",
        "for",
        "with",
        "not",
        "other",
        "than",
        "thereof",
        "whether",
        "of",
        "in",
        "to",
        "a",
        "an",
        "or",
        "units",
        "unit",
        "nes",
        "nec",
        "including",
        "excluding",
        "parts",
        "item",
        "items",
        "no",
        "numbers",
        "number",
        "kg",
        "per",
        "each",
        "any",
        "all",
        "from",
        "by",
    }
)

LEGAL_SUFFIXES = (
    "LIMITED",
    "LTD",
    "PLC",
    "LLC",
    "INCORPORATED",
    "INC",
    "COMPANY",
    "CO",
    "LLP",
    "LP",
)

BLOCKER = "blocker"
WARNING = "warning"
INFO = "info"

CHECK_SPECS: tuple[tuple[str, str], ...] = (
    ("hs_code_in_cet", "HS code is ten digits and carried by the EAC CET tariff"),
    ("description_tariff_match", "Description is English and matches its tariff line"),
    ("idf_number_format", "IDF number matches the IDF number shape"),
    ("container_iso6346", "Container numbers pass the ISO 6346 check digit"),
    ("bl_number_format", "B/L number matches the carrier's number shape"),
    (
        "customs_value_reconciliation",
        "FOB + freight + insurance reconcile to the declared customs value",
    ),
    ("declared_value_band", "Declared value sits inside the band for this HS code and origin"),
    ("importer_pin", "Importer PIN is active and names the consignee"),
)
CHECK_LABELS: dict[str, str] = dict(CHECK_SPECS)

# Where a finding points when it does not cite a field of its own: the place on
# the file an officer would open to see the check's subject. Every report row
# therefore has a document, a field and (when extraction found it) a page.
CHECK_CITATIONS: dict[str, tuple[str, str]] = {
    "hs_code_in_cet": ("commercial_invoice", "hs_code"),
    "description_tariff_match": ("commercial_invoice", "product_name"),
    "idf_number_format": ("idf_permit", "idf_number"),
    "container_iso6346": ("bill_of_lading", "container_number"),
    "bl_number_format": ("shipment", "bill_or_awb_number"),
    "customs_value_reconciliation": ("commercial_invoice", "value"),
    "declared_value_band": ("commercial_invoice", "value"),
    "importer_pin": ("commercial_invoice", "importer_name"),
}


@dataclass(frozen=True)
class Finding:
    """One line of the report: a fact, the document that carries it, its page."""

    check: str
    severity: str
    message: str
    document_type: str = "shipment"
    field_name: str = ""
    page_number: int | None = None
    value: str | None = None
    skipped: bool = False

    def as_dict(self) -> dict[str, object]:
        return {
            "check": self.check,
            "severity": self.severity,
            "message": self.message,
            "document_type": self.document_type,
            "field_name": self.field_name,
            "page_number": self.page_number,
            "value": self.value,
            "skipped": self.skipped,
        }


def _finding(
    check: str,
    severity: str,
    message: str,
    document_type: str = "shipment",
    field_name: str = "",
    page_number: int | None = None,
    value: str | None = None,
    *,
    skipped: bool = False,
) -> Finding:
    return Finding(
        check=check,
        severity=severity,
        message=message,
        document_type=document_type,
        field_name=field_name,
        page_number=page_number,
        value=value,
        skipped=skipped,
    )


@dataclass(frozen=True)
class PreflightContext:
    """Everything the checks read, gathered once."""

    shipment: Shipment
    documents: dict[str, Document]
    states: dict[str, DocumentFieldState]
    valuation: LandedCostValuation | None

    def has(self, document_type: str) -> bool:
        return document_type in self.states

    def unextractable(self, document_type: str) -> bool:
        state = self.states.get(document_type)
        return state is None or state.unextractable

    def text(self, document_type: str, field_name: str) -> str:
        state = self.states.get(document_type)
        if state is None:
            return ""
        value = state.value(field_name)
        return "" if value is None else str(value).strip()

    def decimal(self, document_type: str, field_name: str) -> Decimal | None:
        return _to_decimal(self.text(document_type, field_name))

    def page(self, document_type: str, field_name: str) -> int | None:
        state = self.states.get(document_type)
        return state.page_number(field_name) if state is not None else None


def _to_decimal(value: object) -> Decimal | None:
    if value is None:
        return None
    text = str(value).strip().replace(",", "")
    if not text:
        return None
    try:
        return Decimal(text)
    except (InvalidOperation, ValueError):
        return None


def _documents_by_type(shipment: Shipment) -> dict[str, Document]:
    """The newest document of each type on the file."""
    documents: dict[str, Document] = {}
    for document in shipment.documents.order_by("document_type", "-uploaded_at", "-pk"):
        documents.setdefault(document.document_type, document)
    return documents


def build_context(shipment: Shipment) -> PreflightContext:
    documents = _documents_by_type(shipment)
    states = {
        document_type: document_field_state(document)
        for document_type, document in documents.items()
    }
    valuation = LandedCostValuation.objects.filter(shipment=shipment).first()
    return PreflightContext(
        shipment=shipment,
        documents=documents,
        states=states,
        valuation=valuation,
    )


# --------------------------------------------------------------------------- text


def _is_latin_letter(character: str) -> bool:
    try:
        return unicodedata.name(character).startswith("LATIN")
    except ValueError:  # pragma: no cover - unnamed code points
        return False


def is_english(text: str) -> bool:
    """True when a description is written in the Latin script and has words.

    English is the language of the declaration. A description in another script
    is not something a KRA officer can match against the tariff, so it fails —
    but a Latin name with an accent (`Café`) is still English enough, which is
    why the test counts script rather than ASCII.
    """
    stripped = " ".join(str(text or "").split())
    if not stripped:
        return False
    letters = [character for character in stripped if character.isalpha()]
    if not letters:
        return False
    latin = sum(1 for character in letters if _is_latin_letter(character))
    has_ascii_word = any(
        token.isascii() and token.isalpha() and len(token) >= 2 for token in stripped.split()
    )
    return latin * 2 >= len(letters) and has_ascii_word


def keywords(text: str) -> frozenset[str]:
    """The product words of a description, without grammar or units."""
    tokens = re.findall(r"[a-z0-9]+", str(text or "").lower())
    return frozenset(token for token in tokens if len(token) >= 3 and token not in STOPWORDS)


def name_key(value: str) -> str:
    """A company name reduced to the part that identifies it."""
    words = [word for word in re.split(r"[^A-Za-z0-9]+", str(value or "").upper()) if word]
    while words and words[-1] in LEGAL_SUFFIXES:
        words.pop()
    return "".join(words)


def names_match(left: str, right: str) -> bool:
    """Company names that name the same company.

    Equal after dropping punctuation and a trailing legal suffix, or one is a
    prefix of the other ("Nairobi Retail" against "Nairobi Retail Kenya"): a
    long-form consignee is not a different importer.
    """
    left_key = name_key(left)
    right_key = name_key(right)
    if not left_key or not right_key:
        return False
    if left_key == right_key:
        return True
    shorter, longer = sorted((left_key, right_key), key=len)
    return longer.startswith(shorter) and len(shorter) >= 4


# --------------------------------------------------------------------------- 1


def _hs_codes_in(context: PreflightContext) -> list[tuple[str, str, int | None]]:
    """Every HS code the declaration states, with the document that states it.

    The valuation stores the six-digit nomenclature key (that is what rates hang
    off), so the ten digits the ACD requires can only come from the documents.
    """
    found: list[tuple[str, str, int | None]] = []
    seen: set[str] = set()
    for document_type in ("commercial_invoice", "export_declaration"):
        if not context.has(document_type):
            continue
        raw = context.text(document_type, "hs_code")
        for token in re.split(r"[,;/\s]+", raw):
            code = "".join(character for character in token if character.isalnum()).upper()
            if not code or code in seen:
                continue
            seen.add(code)
            found.append((code, document_type, context.page(document_type, "hs_code")))
    return found


def check_hs_codes(context: PreflightContext) -> list[Finding]:
    check = "hs_code_in_cet"
    declared = _hs_codes_in(context)
    if not declared:
        return [
            _finding(
                check,
                BLOCKER,
                "Neither the commercial invoice nor the export declaration carries an HS "
                "code, so no HS code on this file has been checked.",
                "commercial_invoice",
                "hs_code",
            )
        ]

    findings: list[Finding] = []
    for code, document_type, page in declared:
        if not HS_CODE_PATTERN.match(code):
            findings.append(
                _finding(
                    check,
                    BLOCKER,
                    f"HS code {code!r} is not the ten digits the ACD requires.",
                    document_type,
                    "hs_code",
                    page,
                    code,
                )
            )
            continue
        if lookup_hs6_or_none(code) is None:
            findings.append(
                _finding(
                    check,
                    BLOCKER,
                    f"HS code {code} is not in the EAC CET nomenclature.",
                    document_type,
                    "hs_code",
                    page,
                    code,
                )
            )
            continue
        if configured_duty_rate(code) is None:
            findings.append(
                _finding(
                    check,
                    WARNING,
                    f"HS code {code} has no CET band configured; the duty rate on the valued "
                    "line is the operator's entry.",
                    document_type,
                    "hs_code",
                    page,
                    code,
                )
            )

    valuation = context.valuation
    if valuation is None:
        findings.append(
            _finding(
                check,
                BLOCKER,
                "There is no saved landed-cost valuation, so the declared HS codes cannot be "
                "matched to a valued line.",
                "commercial_invoice",
                "hs_code",
            )
        )
    else:
        declared_prefixes = {code[:6] for code, _document, _page in declared if code[:6].isdigit()}
        for line in valuation.lines.all():
            if line.hs_code not in declared_prefixes:
                findings.append(
                    _finding(
                        check,
                        BLOCKER,
                        f"Valued line {line.line_number} (HS {line.hs_code}) has no ten-digit HS "
                        "code on the invoice or the export declaration.",
                        "commercial_invoice",
                        "hs_code",
                        context.page("commercial_invoice", "hs_code"),
                        line.hs_code,
                    )
                )

    if not findings:
        findings.append(
            _finding(
                check,
                INFO,
                f"{len(declared)} declared HS code(s) are ten digits, carried by the EAC CET, and "
                "every valued line is declared.",
            )
        )
    return findings


# --------------------------------------------------------------------------- 2


def check_description(context: PreflightContext) -> list[Finding]:
    check = "description_tariff_match"
    valuation = context.valuation
    if valuation is None:
        return [
            _finding(
                check,
                BLOCKER,
                "There is no saved landed-cost valuation, so no product description has "
                "been checked.",
                field_name="description",
            )
        ]

    findings: list[Finding] = []
    page = context.page("commercial_invoice", "product_name")
    # The officer reads the invoice, so its wording is what is judged; the
    # valuation line's description is the operator's fallback.
    invoice_description = " ".join(context.text("commercial_invoice", "product_name").split())
    checked = 0
    for line in valuation.lines.all():
        description = " ".join((invoice_description or str(line.description or "")).split())
        if not description:
            findings.append(
                _finding(
                    check,
                    BLOCKER,
                    f"Line {line.line_number} has no product description.",
                    "commercial_invoice",
                    "product_name",
                    page,
                )
            )
            continue
        if not is_english(description):
            findings.append(
                _finding(
                    check,
                    BLOCKER,
                    f"Line {line.line_number} describes {description!r} in a script that is "
                    "not English; the declaration is written in English.",
                    "commercial_invoice",
                    "product_name",
                    page,
                    description,
                )
            )
            continue

        tariff_descriptions = tariff_context(line.hs_code)
        if not tariff_descriptions:
            findings.append(
                _finding(
                    check,
                    INFO,
                    f"Line {line.line_number}: HS {line.hs_code or '—'} is not in the CET, so "
                    "there is no tariff wording to compare the description with.",
                    "commercial_invoice",
                    "product_name",
                    page,
                )
            )
            continue

        checked += 1
        product_words = keywords(description)
        tariff_words: set[str] = set()
        for wording in tariff_descriptions:
            tariff_words.update(keywords(wording))
        if not product_words & tariff_words:
            findings.append(
                _finding(
                    check,
                    WARNING,
                    f"Line {line.line_number} ({description!r}) shares no word with its "
                    f"tariff line: {tariff_descriptions[0][:120]!r}.",
                    "commercial_invoice",
                    "product_name",
                    page,
                    description,
                )
            )

    if not findings:
        findings.append(
            _finding(
                check,
                INFO,
                f"{checked} line(s): every description is English and matches its tariff " "line.",
            )
        )
    return findings


# --------------------------------------------------------------------------- 3


def check_idf(context: PreflightContext) -> list[Finding]:
    check = "idf_number_format"
    if not context.has("idf_permit"):
        return [
            _finding(
                check,
                BLOCKER,
                "The IDF/permit is not in the packet, so no IDF number can be checked.",
                "idf_permit",
                "idf_number",
            )
        ]
    if context.unextractable("idf_permit"):
        return [
            _finding(
                check,
                BLOCKER,
                "The IDF/permit has no readable text, so its number cannot be checked.",
                "idf_permit",
                "idf_number",
            )
        ]

    number = context.text("idf_permit", "idf_number")
    page = context.page("idf_permit", "idf_number")
    if not number:
        return [
            _finding(
                check,
                BLOCKER,
                "The IDF/permit carries no IDF number.",
                "idf_permit",
                "idf_number",
                page,
            )
        ]
    if not IDF_NUMBER_PATTERN.match(number):
        return [
            _finding(
                check,
                BLOCKER,
                f"IDF number {number!r} is not an IDF prefix followed by a number of at "
                "least six characters.",
                "idf_permit",
                "idf_number",
                page,
                number,
            )
        ]
    return [
        _finding(
            check,
            INFO,
            f"IDF number {number} matches the IDF number shape.",
            "idf_permit",
            "idf_number",
            page,
            number,
        )
    ]


# --------------------------------------------------------------------------- 4


def check_containers(context: PreflightContext) -> list[Finding]:
    check = "container_iso6346"
    mode = (context.shipment.transport_mode or "").strip()
    if not mode:
        return [
            _finding(
                check,
                WARNING,
                "The file states no transport mode, so container numbers were not checked.",
                field_name="transport_mode",
                skipped=True,
            )
        ]
    if mode != "sea":
        return [
            _finding(
                check,
                INFO,
                f"{mode.capitalize()} shipment: no container number is required.",
                field_name="transport_mode",
                skipped=True,
            )
        ]
    if not context.has("bill_of_lading"):
        return [
            _finding(
                check,
                BLOCKER,
                "The bill of lading is not in the packet, so its container numbers cannot be "
                "checked.",
                "bill_of_lading",
                "container_number",
            )
        ]

    raw = context.text("bill_of_lading", "container_number")
    page = context.page("bill_of_lading", "container_number")
    numbers = [token for token in CONTAINER_SPLIT.split(raw) if token]
    if not numbers:
        return [
            _finding(
                check,
                WARNING,
                "The bill of lading carries no container number; if the cargo is "
                "consolidated, say so on the file.",
                "bill_of_lading",
                "container_number",
                page,
            )
        ]

    findings: list[Finding] = []
    for number in numbers:
        try:
            validate_container_number(number.upper())
        except ValueError as error:
            findings.append(
                _finding(
                    check,
                    BLOCKER,
                    f"{error.args[0] if error.args else f'invalid container number: {number}'}.",
                    "bill_of_lading",
                    "container_number",
                    page,
                    number,
                )
            )
    if not findings:
        findings.append(
            _finding(
                check,
                INFO,
                f"{len(numbers)} container number(s) pass the ISO 6346 check digit: "
                f"{', '.join(number.upper() for number in numbers)}.",
                "bill_of_lading",
                "container_number",
                page,
            )
        )
    return findings


# --------------------------------------------------------------------------- 5


def check_bill_of_lading_number(context: PreflightContext) -> list[Finding]:
    check = "bl_number_format"
    mode = (context.shipment.transport_mode or "").strip()
    if mode == "air":
        return [
            _finding(
                check,
                INFO,
                "Air shipment: the transport document is an airway bill, not an ocean bill "
                "of lading.",
                "airway_bill",
                "document_number",
                context.page("airway_bill", "weight"),
                skipped=True,
            )
        ]
    if mode and mode != "sea":
        return [
            _finding(
                check,
                INFO,
                f"{mode.capitalize()} shipment: no ocean bill of lading number to check.",
                field_name="bill_or_awb_number",
                skipped=True,
            )
        ]

    number = " ".join(str(context.shipment.bill_or_awb_number or "").split()).upper()
    if not number:
        return [
            _finding(
                check,
                BLOCKER,
                "The file has no bill of lading number.",
                "shipment",
                "bill_or_awb_number",
            )
        ]

    digits = sum(1 for character in number if character.isdigit())
    if not BL_NUMBER_PATTERN.match(number) or digits < BL_NUMBER_MIN_DIGITS:
        return [
            _finding(
                check,
                BLOCKER,
                f"B/L number {number!r} is not 5 to 30 characters of letters, digits and "
                f"separators carrying at least {BL_NUMBER_MIN_DIGITS} digits.",
                "shipment",
                "bill_or_awb_number",
                None,
                number,
            )
        ]

    prefix = number[:4] if number[:4].isalpha() else ""
    carrier = CARRIER_SCAC.get(prefix)
    if carrier:
        message = (
            f"B/L number {number} carries the {carrier} SCAC prefix and matches the "
            "structural shape of an ocean bill."
        )
    else:
        message = (
            f"B/L number {number} matches the structural shape of an ocean bill; prefix "
            f"{prefix or '—'} is not in the carrier table, so no carrier was named."
        )
    return [
        _finding(
            check,
            INFO,
            message,
            "shipment",
            "bill_or_awb_number",
            None,
            number,
        )
    ]


# --------------------------------------------------------------------------- 6


def check_customs_value(context: PreflightContext) -> list[Finding]:
    check = "customs_value_reconciliation"
    valuation = context.valuation
    if valuation is None:
        return [
            _finding(
                check,
                BLOCKER,
                "There is no saved landed-cost valuation, so the declared customs value "
                "cannot be reconciled.",
                field_name="cif",
            )
        ]

    declared_fob = _to_decimal(valuation.totals.get("fob"))
    freight = _to_decimal(valuation.totals.get("freight"))
    insurance = _to_decimal(valuation.totals.get("insurance"))
    declared_cif = _to_decimal(valuation.totals.get("cif"))
    if declared_fob is None or freight is None or insurance is None or declared_cif is None:
        return [
            _finding(
                check,
                BLOCKER,
                "The saved valuation does not carry its FOB, freight, insurance and customs "
                "value, so nothing can be reconciled.",
                field_name="cif",
            )
        ]

    page = context.page("commercial_invoice", "value")
    invoice_total = context.decimal("commercial_invoice", "value")
    if invoice_total is None:
        return [
            _finding(
                check,
                BLOCKER,
                "The commercial invoice carries no total value, so the declaration cannot be "
                "reconciled against it.",
                "commercial_invoice",
                "value",
                page,
            )
        ]

    findings: list[Finding] = []
    if abs(invoice_total - declared_fob) > VALUE_TOLERANCE:
        findings.append(
            _finding(
                check,
                BLOCKER,
                f"The invoice total {invoice_total} does not match the FOB {declared_fob} the "
                "valuation was saved on.",
                "commercial_invoice",
                "value",
                page,
                str(invoice_total),
            )
        )

    expected = cif_value_for(declared_fob, freight, insurance, valuation.incoterm)
    if abs(expected - declared_cif) > VALUE_TOLERANCE:
        findings.append(
            _finding(
                check,
                BLOCKER,
                f"FOB {declared_fob} + freight {freight} + insurance {insurance} = "
                f"{expected}, but the declared customs value is {declared_cif}.",
                "commercial_invoice",
                "value",
                page,
                str(declared_cif),
            )
        )

    if not findings:
        if str(valuation.incoterm).upper() in TOTAL_INCLUDES_FREIGHT_AND_INSURANCE:
            message = (
                f"Invoice total {invoice_total} is the declared customs value "
                f"({valuation.incoterm}: freight {freight} and insurance {insurance} are "
                "already inside it)."
            )
        else:
            message = (
                f"FOB {declared_fob} + freight {freight} + insurance {insurance} = "
                f"{declared_cif} ({valuation.incoterm or 'terms unset'})."
            )
        findings.append(
            _finding(
                check,
                INFO,
                message,
                "commercial_invoice",
                "value",
                page,
                str(invoice_total),
            )
        )
    return findings


# --------------------------------------------------------------------------- 7


def _unit_fob(line: ValuationLine) -> Decimal | None:
    quantity = line.quantity if isinstance(line.quantity, Decimal) else _to_decimal(line.quantity)
    line_fob = line.line_fob if isinstance(line.line_fob, Decimal) else _to_decimal(line.line_fob)
    if quantity is None or line_fob is None or quantity <= 0:
        return None
    return line_fob / quantity


def check_value_band(context: PreflightContext) -> list[Finding]:
    check = "declared_value_band"
    valuation = context.valuation
    if valuation is None:
        return [
            _finding(
                check,
                BLOCKER,
                "There is no saved landed-cost valuation, so no declared value can be "
                "compared with history.",
                "commercial_invoice",
                "unit_price",
                context.page("commercial_invoice", "unit_price"),
            )
        ]

    origin = str(context.shipment.port_of_loading or "").strip().upper()
    if not origin:
        return [
            _finding(
                check,
                WARNING,
                "The file states no port of loading, so no origin-specific band exists.",
                field_name="port_of_loading",
                skipped=True,
            )
        ]

    findings: list[Finding] = []
    compared = 0
    for line in valuation.lines.all():
        unit_fob = _unit_fob(line)
        if unit_fob is None:
            findings.append(
                _finding(
                    check,
                    WARNING,
                    f"Line {line.line_number} has no quantity or FOB, so it has no unit value "
                    "to compare.",
                    "commercial_invoice",
                    "quantity",
                    context.page("commercial_invoice", "quantity"),
                )
            )
            continue
        hs_prefix = re.sub(r"[^0-9]", "", str(line.hs_code or ""))[:6]
        if len(hs_prefix) < 6:
            findings.append(
                _finding(
                    check,
                    WARNING,
                    f"Line {line.line_number} has no six-digit HS code, so no comparable "
                    "history can be found.",
                    "commercial_invoice",
                    "hs_code",
                    context.page("commercial_invoice", "hs_code"),
                )
            )
            continue

        history = [
            value
            for value in (
                _unit_fob(other)
                for other in ValuationLine.objects.select_related("valuation__shipment")
                .filter(
                    hs_code__startswith=hs_prefix,
                    valuation__currency=valuation.currency,
                    valuation__shipment__port_of_loading__iexact=origin,
                )
                .exclude(valuation__shipment_id=context.shipment.pk)
            )
            if value is not None
        ]
        if len(history) < MIN_HISTORY_LINES:
            findings.append(
                _finding(
                    check,
                    INFO,
                    f"Line {line.line_number}: {len(history)} comparable line(s) on file for "
                    f"HS {hs_prefix} from {origin} in {valuation.currency}; a band needs "
                    f"{MIN_HISTORY_LINES}.",
                    "commercial_invoice",
                    "unit_price",
                    context.page("commercial_invoice", "unit_price"),
                )
            )
            continue

        middle = median(history)
        deviations = [abs(value - middle) for value in history]
        spread = median(deviations) * HISTORY_MAD_FACTOR
        tolerance = max(spread, abs(middle) * HISTORY_FLOOR_FRACTION)
        compared += 1
        if abs(unit_fob - middle) > tolerance:
            findings.append(
                _finding(
                    check,
                    WARNING,
                    f"Line {line.line_number}: unit FOB {unit_fob:.2f} {valuation.currency} is "
                    f"outside the band {middle - tolerance:.2f}–{middle + tolerance:.2f} built "
                    f"from {len(history)} prior line(s) on HS {hs_prefix} from {origin}.",
                    "commercial_invoice",
                    "unit_price",
                    context.page("commercial_invoice", "unit_price"),
                    f"{unit_fob:.2f}",
                )
            )

    if not findings:
        findings.append(
            _finding(
                check,
                INFO,
                f"{compared} line(s) sit inside the historical band for their HS code and "
                f"origin ({origin}, {valuation.currency}).",
            )
        )
    return findings


# --------------------------------------------------------------------------- 8


def check_importer_pin(context: PreflightContext) -> list[Finding]:
    check = "importer_pin"
    shipment = context.shipment
    client = shipment.importer_client
    if client is None:
        return [
            _finding(
                check,
                BLOCKER,
                "The file is not attached to an importer client, so no PIN can be checked.",
                field_name="importer_client",
            )
        ]
    if not client.is_active:
        return [
            _finding(
                check,
                BLOCKER,
                f"Importer {client.name} is inactive.",
                "importer_client",
                "is_active",
            )
        ]

    pin = str(client.tax_id or "").strip().upper()
    findings: list[Finding] = []
    if not pin:
        findings.append(
            _finding(
                check,
                BLOCKER,
                f"No KRA PIN is on file for {client.name}.",
                "importer_client",
                "tax_id",
            )
        )
    elif not KRA_PIN_PATTERN.match(pin):
        findings.append(
            _finding(
                check,
                BLOCKER,
                f"Importer PIN {pin} is not the KRA shape: a letter, nine digits and a letter.",
                "importer_client",
                "tax_id",
                value=pin,
            )
        )

    if not names_match(client.name, shipment.importer_name):
        findings.append(
            _finding(
                check,
                BLOCKER,
                f"The importer client {client.name!r} does not match the consignee "
                f"{shipment.importer_name!r} on the file.",
                field_name="importer_name",
                value=shipment.importer_name,
            )
        )

    consignee = context.text("bill_of_lading", "consignee_name") or context.text(
        "airway_bill", "consignee_name"
    )
    if consignee and not names_match(client.name, consignee):
        findings.append(
            _finding(
                check,
                BLOCKER,
                f"The transport document names the consignee {consignee!r}, which is not the "
                f"importer client {client.name!r}.",
                "bill_of_lading" if context.has("bill_of_lading") else "airway_bill",
                "consignee_name",
                context.page(
                    "bill_of_lading" if context.has("bill_of_lading") else "airway_bill",
                    "consignee_name",
                ),
                consignee,
            )
        )

    if not findings:
        findings.append(
            _finding(
                check,
                INFO,
                f"PIN {pin} is active and names {client.name}.",
                "importer_client",
                "tax_id",
                value=pin,
            )
        )
    return findings


CHECKS: dict[str, Callable[[PreflightContext], list[Finding]]] = {
    "hs_code_in_cet": check_hs_codes,
    "description_tariff_match": check_description,
    "idf_number_format": check_idf,
    "container_iso6346": check_containers,
    "bl_number_format": check_bill_of_lading_number,
    "customs_value_reconciliation": check_customs_value,
    "declared_value_band": check_value_band,
    "importer_pin": check_importer_pin,
}


def _check_status(findings: list[Finding]) -> str:
    if any(finding.severity == BLOCKER for finding in findings):
        return "fail"
    if any(finding.severity == WARNING for finding in findings):
        return "warn"
    if findings and all(finding.skipped for finding in findings):
        return "skipped"
    return "pass"


def _overall(findings: list[Finding]) -> str:
    if any(finding.severity == BLOCKER for finding in findings):
        return PreflightStatus.BLOCKED
    if any(finding.severity == WARNING for finding in findings):
        return PreflightStatus.WARNED
    return PreflightStatus.CLEAR


def build_report(shipment: Shipment) -> dict[str, object]:
    """Run all eight checks and assemble the three-state report."""
    context = build_context(shipment)
    findings: list[Finding] = []
    checks: list[dict[str, object]] = []
    for key, label in CHECK_SPECS:
        produced = CHECKS[key](context)
        findings.extend(produced)
        checks.append(
            {
                "key": key,
                "label": label,
                "status": _check_status(produced),
                "findings": len([finding for finding in produced if not finding.skipped]),
                "detail": produced[0].message if produced else "No result.",
            }
        )

    def select(severity: str) -> list[dict[str, object]]:
        rows: list[dict[str, object]] = []
        for finding in findings:
            if finding.severity != severity:
                continue
            row = finding.as_dict()
            if not row["field_name"]:
                row["document_type"], row["field_name"] = CHECK_CITATIONS[finding.check]
            if row["page_number"] is None:
                # The page is read from the cited document's own extraction, so a
                # row is jumpable whenever the field it names has a page at all.
                row["page_number"] = context.page(str(row["document_type"]), str(row["field_name"]))
            rows.append(row)
        return rows

    return {
        "rules_version": PREFLIGHT_RULES_VERSION,
        "overall_status": str(_overall(findings)),
        "counts": {
            "blockers": len(select(BLOCKER)),
            "warnings": len(select(WARNING)),
            "info": len(select(INFO)),
        },
        "checks": checks,
        "blockers": select(BLOCKER),
        "warnings": select(WARNING),
        "info": select(INFO),
        "generated_at": timezone.now().isoformat(),
    }


def run_preflight(shipment: Shipment, *, actor=None) -> PreflightRun:
    """Run the eight checks and persist the report that produced the verdict."""
    report = build_report(shipment)
    return PreflightRun.objects.create(
        shipment=shipment,
        overall_status=str(report["overall_status"]),
        result=report,
        created_by=actor if getattr(actor, "pk", None) else None,
    )


def latest_preflight(shipment: Shipment) -> PreflightRun | None:
    """The pre-flight that speaks for this file: the newest one."""
    return shipment.preflight_runs.order_by("-created_at", "-pk").first()


def report_payload(run: PreflightRun) -> dict[str, object]:
    """One pre-flight run as the API returns it, stored report included."""
    stored = dict(run.result or {})
    return {
        "id": run.pk,
        "shipment_id": run.shipment_id,
        "reference": run.shipment.reference,
        "overall_status": run.overall_status,
        "rules_version": stored.get("rules_version", PREFLIGHT_RULES_VERSION),
        "created_at": run.created_at.isoformat(),
        "created_by": run.created_by.get_username() if run.created_by else None,
        "counts": stored.get("counts", {"blockers": 0, "warnings": 0, "info": 0}),
        "checks": stored.get("checks", []),
        "blockers": stored.get("blockers", []),
        "warnings": stored.get("warnings", []),
        "info": stored.get("info", []),
    }
