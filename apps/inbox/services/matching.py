"""Does this attachment belong to a shipment we already have?

The rules are deliberately boring: read the identifiers a trade document always
states, then look for a shipment that already carries one of them. A bill of
lading number is near-proof; a container number is strong because it was
extracted from a filed document rather than typed; an invoice number is strong
for the same reason; an importer name alone is a suggestion, never proof.

When nothing matches and the classification is confident, the inbox opens a
draft shipment itself and flags it ``created_from_inbox``. Fields it cannot read
stay empty — a draft with a guessed port of discharge is worse than a draft with
none, because nothing downstream could tell the difference.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal

from django.db.models import Q

from apps.documents.extractors.errors import ExtractionError
from apps.documents.extractors.pdf_source import PdfTextSource
from apps.documents.models import ExtractionRun
from apps.shipments.models import Shipment
from apps.shipments.services.references import next_shipment_reference

# A confident classification may open a draft on its own. Below this the packet
# waits for a clerk: the register must not fill with half-read emails.
AUTO_CREATE_MIN_CONFIDENCE = 0.8

BL_PATTERN = re.compile(
    r"(?:B\s*/\s*L|BILL\s+OF\s+LADING|AWB|MAWB|HAWB)\s*(?:NO\.?|NUMBER|#)?\s*[:#]?\s*"
    r"([A-Z]{2,4}\d{6,12}|\d{10,14}|[A-Z0-9]{8,20})",
    re.IGNORECASE,
)
CONTAINER_PATTERN = re.compile(r"\b([A-Z]{4}\d{7})\b")
INVOICE_PATTERN = re.compile(
    r"(?:INVOICE|INV)\s*(?:NO\.?|NUMBER|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9/.-]{2,24})",
    re.IGNORECASE,
)
IMPORTER_PATTERN = re.compile(
    r"(?:CONSIGNEE|IMPORTER|BUYER)\s*(?:NAME)?\s*:\s*([A-Za-z][A-Za-z0-9 &.,'()/-]{2,60})",
    re.IGNORECASE,
)
SUPPLIER_PATTERN = re.compile(
    r"(?:SUPPLIER|SHIPPER|EXPORTER)\s*(?:NAME)?\s*:\s*([A-Za-z][A-Za-z0-9 &.,'()/-]{2,60})",
    re.IGNORECASE,
)
POL_PATTERN = re.compile(
    r"PORT\s+OF\s+LOADING\s*:\s*([A-Za-z]{3,20})",
    re.IGNORECASE,
)
POD_PATTERN = re.compile(
    r"PORT\s+OF\s+DISCHARGE\s*:\s*([A-Za-z]{3,20})",
    re.IGNORECASE,
)
ATA_PATTERN = re.compile(
    r"\b(?:ATA|ARRIVAL\s+DATE|DATE\s+OF\s+ARRIVAL)\b\s*[:]?\s*"
    r"(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})",
    re.IGNORECASE,
)
ETA_PATTERN = re.compile(
    r"\b(?:ETA|ESTIMATED\s+ARRIVAL(?:\s+DATE)?)\b\s*[: ]?\s*"
    r"(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Signals:
    """Identifiers read off one document. Absent means absent, never guessed."""

    bill_or_awb: str = ""
    containers: tuple[str, ...] = ()
    invoice_numbers: tuple[str, ...] = ()
    importer_name: str = ""
    supplier_name: str = ""
    port_of_loading: str = ""
    port_of_discharge: str = ""
    ata_date: str = ""
    eta_date: str = ""

    @property
    def is_empty(self) -> bool:
        return not any(
            (
                self.bill_or_awb,
                self.containers,
                self.invoice_numbers,
                self.importer_name,
            )
        )


@dataclass(frozen=True)
class MatchCandidate:
    """One shipment that might own the attachment, and why.

    ``supporting_identifiers`` are the packet identifiers that point at this
    shipment; ``conflicting_identifiers`` are the ones that point away. Both
    travel with the candidate because a suggestion a clerk cannot inspect is
    only a guess with a reference number.
    """

    shipment: Shipment
    confidence: float
    reason: str
    basis: str
    supporting_identifiers: tuple[str, ...] = ()
    conflicting_identifiers: tuple[str, ...] = ()

    @property
    def label(self) -> str:
        return f"Looks like {self.shipment.reference} — {self.reason}"


@dataclass
class DraftResult:
    """What the inbox decided to do with a packet on its own."""

    shipment: Shipment | None = None
    created: bool = False
    reason: str = ""
    skipped: tuple[str, ...] = field(default_factory=tuple)


def normalise(value: str) -> str:
    return re.sub(r"[^A-Z0-9]+", "", str(value).upper())


def extract_signals(text: str) -> Signals:
    """Read the identifiers a document states, tolerating line noise."""
    bill = ""
    for match in BL_PATTERN.finditer(text):
        candidate = match.group(1).strip()
        if normalise(candidate) and not normalise(candidate).isdigit():
            bill = candidate
            break
    # A bill of lading number can look exactly like a container number (four
    # letters, seven digits). The B/L field already holds it, so it must not be
    # offered a second time as a container.
    bill_token = normalise(bill)
    containers = tuple(
        dict.fromkeys(
            match.group(1)
            for match in CONTAINER_PATTERN.finditer(text)
            if normalise(match.group(1)) != bill_token
        )
    )
    invoices = tuple(
        dict.fromkeys(m.group(1).strip(".,;:") for m in INVOICE_PATTERN.finditer(text))
    )
    importer = ""
    for match in IMPORTER_PATTERN.finditer(text):
        name = match.group(1).strip(" .,;:")
        if len(name) > 2:
            importer = name
            break
    supplier = ""
    for match in SUPPLIER_PATTERN.finditer(text):
        name = match.group(1).strip(" .,;:")
        if len(name) > 2:
            supplier = name
            break
    pol = POL_PATTERN.search(text)
    pod = POD_PATTERN.search(text)
    ata = ATA_PATTERN.search(text)
    eta = ETA_PATTERN.search(text)
    return Signals(
        bill_or_awb=bill,
        containers=containers,
        invoice_numbers=invoices,
        importer_name=importer,
        supplier_name=supplier,
        port_of_loading=pol.group(1).strip() if pol else "",
        port_of_discharge=pod.group(1).strip() if pod else "",
        ata_date=ata.group(1).strip() if ata else "",
        eta_date=eta.group(1).strip() if eta else "",
    )


def signals_for_attachment(attachment) -> Signals:
    """Signals for a filed attachment, empty when the PDF cannot be read."""
    if not attachment.file:
        return Signals()
    try:
        path = attachment.file.path
        pages = PdfTextSource(path).pages()
    except (ExtractionError, ValueError, NotImplementedError):
        return Signals()
    return extract_signals("\n".join(pages))


def _extracted_values(run: ExtractionRun) -> set[str]:
    """Every string an extraction run recorded, normalised, for identifier hits."""
    values: set[str] = set()
    for entry in (run.fields or {}).values():
        if not isinstance(entry, dict):
            continue
        value = entry.get("value")
        if value in (None, ""):
            continue
        values.add(normalise(value))
    return values


def _normalise_name(value: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^A-Z0-9 ]", " ", str(value).upper())).strip()


def suggest_shipments(signals: Signals, queryset) -> list[MatchCandidate]:
    """Rank the shipments that could own these documents.

    Every identifier that points at a shipment is kept on the candidate, and
    the identifiers that point away from it are named as conflicts. The
    strongest single identifier still sets the confidence and the headline
    reason — a B/L match is not diluted by also matching the importer — but
    the clerk sees the whole evidence, including the awkward parts.
    """
    candidates: dict[int, MatchCandidate] = {}

    def offer(
        shipment: Shipment,
        confidence: float,
        reason: str,
        basis: str,
        supporting: str = "",
    ) -> None:
        existing = candidates.get(shipment.pk)
        supporting_now = existing.supporting_identifiers if existing else ()
        if supporting and supporting not in supporting_now:
            supporting_now = (*supporting_now, supporting)
        if existing is None or confidence > existing.confidence:
            candidates[shipment.pk] = MatchCandidate(
                shipment,
                confidence,
                reason,
                basis,
                supporting_identifiers=supporting_now,
                conflicting_identifiers=existing.conflicting_identifiers if existing else (),
            )
        elif supporting_now != supporting_identifiers(existing):
            candidates[shipment.pk] = MatchCandidate(
                shipment,
                existing.confidence,
                existing.reason,
                existing.basis,
                supporting_identifiers=supporting_now,
                conflicting_identifiers=existing.conflicting_identifiers,
            )

    def supporting_identifiers(candidate: MatchCandidate | None) -> tuple[str, ...]:
        return candidate.supporting_identifiers if candidate else ()

    bill = normalise(signals.bill_or_awb)
    if bill:
        for shipment in queryset.filter(bill_or_awb_number__gt=""):
            if normalise(shipment.bill_or_awb_number) == bill:
                offer(
                    shipment,
                    0.95,
                    f"B/L {signals.bill_or_awb} matches",
                    "bill_of_lading",
                    supporting=f"B/L {signals.bill_or_awb}",
                )

    identifiers = {value for value in (normalise(v) for v in signals.containers) if value}
    identifiers |= {value for value in (normalise(v) for v in signals.invoice_numbers) if value}
    if identifiers:
        runs = (
            ExtractionRun.objects.filter(document__shipment__in=queryset)
            .select_related("document__shipment")
            .order_by("-created_at")
        )
        seen: set[tuple[int, str]] = set()
        for run in runs:
            hits = identifiers & _extracted_values(run)
            if not hits:
                continue
            shipment = run.document.shipment
            for value in sorted(hits):
                key = (shipment.pk, value)
                if key in seen:
                    continue
                seen.add(key)
                is_container = any(normalise(c) == value for c in signals.containers)
                offer(
                    shipment,
                    0.9 if is_container else 0.85,
                    f"{'Container' if is_container else 'Invoice'} {value} matches",
                    "container" if is_container else "invoice",
                    supporting=f"{'Container' if is_container else 'Invoice'} {value}",
                )

    importer = signals.importer_name.strip()
    if len(importer) > 3:
        for shipment in queryset.filter(importer_name__icontains=importer):
            offer(
                shipment,
                0.6,
                f"Importer {importer} matches",
                "importer",
                supporting=f"Importer {importer}",
            )

    ranked: list[MatchCandidate] = []
    for candidate in candidates.values():
        shipment = candidate.shipment
        conflicts: list[str] = []
        if bill and shipment.bill_or_awb_number and normalise(shipment.bill_or_awb_number) != bill:
            conflicts.append(
                f"B/L on the packet ({signals.bill_or_awb}) differs from "
                f"{shipment.reference} ({shipment.bill_or_awb_number})"
            )
        if importer and shipment.importer_name:
            packet_name = _normalise_name(importer)
            shipment_name = _normalise_name(shipment.importer_name)
            if packet_name not in shipment_name and shipment_name not in packet_name:
                conflicts.append(
                    f"Importer on the packet ({importer}) differs from "
                    f"{shipment.reference} ({shipment.importer_name})"
                )
        ranked.append(
            MatchCandidate(
                shipment,
                candidate.confidence,
                candidate.reason,
                candidate.basis,
                supporting_identifiers=candidate.supporting_identifiers,
                conflicting_identifiers=tuple(conflicts),
            )
        )
    return sorted(ranked, key=lambda candidate: (-candidate.confidence, candidate.shipment.pk))


def best_match(signals: Signals, queryset) -> MatchCandidate | None:
    ranked = suggest_shipments(signals, queryset)
    return ranked[0] if ranked else None


def _parse_ata(value: str):
    from datetime import date

    from dateutil import parser as date_parser

    if not value:
        return None
    try:
        parsed = date_parser.parse(value, dayfirst=True).date()
    except (ValueError, OverflowError):
        return None
    return parsed if parsed.year >= 1990 and parsed <= date.today() else None


def draft_fields(signals: Signals) -> dict[str, object]:
    """Shipment fields a draft may carry. Unknown stays empty, never defaulted."""
    fields: dict[str, object] = {}
    if signals.importer_name:
        fields["importer_name"] = signals.importer_name
    if signals.bill_or_awb:
        fields["bill_or_awb_number"] = signals.bill_or_awb
    if signals.port_of_loading:
        fields["port_of_loading"] = signals.port_of_loading[:5].upper()
    if signals.port_of_discharge:
        fields["port_of_discharge"] = signals.port_of_discharge[:5].upper()
    ata = _parse_ata(signals.ata_date)
    if ata is not None:
        fields["ata_date"] = ata
    return fields


def create_draft_shipment(*, workspace, created_by, signals: Signals) -> Shipment:
    """Open a shipment the inbox found itself, flagged for review."""
    fields = draft_fields(signals)
    importer_name = str(fields.pop("importer_name", "") or "")
    shipment = Shipment.objects.create(
        reference=next_shipment_reference(),
        importer_name=importer_name or "Unnamed importer — confirm",
        workspace=workspace,
        created_by=created_by,
        created_from_inbox=True,
        **fields,
    )
    return shipment


def confidence_is_high(confidence: Decimal | float | None) -> bool:
    if confidence is None:
        return False
    return float(confidence) >= AUTO_CREATE_MIN_CONFIDENCE


def shipments_for_workspace(workspace):
    """The shipments an inbox message may be compared against."""
    queryset = Shipment.objects.all()
    if workspace is None:
        return queryset.none()
    return queryset.filter(Q(workspace=workspace) | Q(workspace__isnull=True))
