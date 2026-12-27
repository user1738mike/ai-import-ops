"""Query-parameter parsing for the control tower list, summary, and export.

The landing view is exception-first: one shipment list, five triage buckets,
and four secondary filters. Triage depends on documents, the latest check, and
recorded resolutions, so rows are filtered by triage in Python over an
already-prefetched queryset rather than with unreadable SQL.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from django.core.paginator import EmptyPage, Paginator
from django.db.models import Exists, OuterRef, Q, TextField
from django.db.models.functions import Cast
from rest_framework.exceptions import ValidationError

from apps.documents.models import ExtractionRun
from apps.shipments.models import ClearanceStage, Shipment, ShipmentTransportMode
from apps.shipments.services.triage import ShipmentTriage

TRIAGE_STATUSES = (
    "all",
    "missing_paperwork",
    "data_mismatches",
    "demurrage_risk",
    "ready_to_lodge",
)

PAGE_SIZES = (10, 25, 50)
DEFAULT_PAGE_SIZE = 25
MAX_PAGE_SIZE = 50


def _extracted_values_contain(term: str):
    """Match a term anywhere in a shipment's extracted document fields."""
    return Exists(
        ExtractionRun.objects.filter(document__shipment=OuterRef("pk"))
        .annotate(fields_text=Cast("fields", TextField()))
        .filter(fields_text__icontains=term)
    )


@dataclass(frozen=True)
class ShipmentFilters:
    search: str = ""
    status: str = "all"
    transport_mode: str = ""
    port_of_discharge: str = ""
    clearance_stage: str = ""
    importer_client: str = ""

    @classmethod
    def parse(cls, params: Any) -> ShipmentFilters:
        status = str(params.get("status", "all") or "all").strip()
        if status not in TRIAGE_STATUSES:
            raise ValidationError(
                {"status": f"status must be one of: {', '.join(TRIAGE_STATUSES)}"}
            )

        transport_mode = str(params.get("transport_mode", "") or "").strip()
        modes = {value for value, _label in ShipmentTransportMode.choices}
        if transport_mode and transport_mode not in modes:
            raise ValidationError({"transport_mode": "Unknown transport mode."})

        clearance_stage = str(params.get("clearance_stage", "") or "").strip()
        if clearance_stage and clearance_stage not in {
            value for value, _ in ClearanceStage.choices
        }:
            raise ValidationError({"clearance_stage": "Unknown clearance stage."})

        importer_client = str(params.get("importer_client", "") or "").strip()
        if importer_client and not importer_client.isdigit():
            raise ValidationError(
                {"importer_client": "importer_client must be a numeric importer client id."}
            )

        return cls(
            search=str(params.get("search", "") or "").strip(),
            status=status,
            transport_mode=transport_mode,
            port_of_discharge=str(params.get("port_of_discharge", "") or "").strip().upper(),
            clearance_stage=clearance_stage,
            importer_client=importer_client,
        )

    def apply(self, queryset):
        """Secondary filters, applied in the database."""
        if self.search:
            queryset = queryset.filter(
                Q(reference__icontains=self.search)
                | Q(bill_or_awb_number__icontains=self.search)
                | Q(importer_name__icontains=self.search)
                | Q(importer_client__name__icontains=self.search)
                | _extracted_values_contain(self.search)
            )
        if self.transport_mode:
            queryset = queryset.filter(transport_mode=self.transport_mode)
        if self.port_of_discharge:
            queryset = queryset.filter(port_of_discharge=self.port_of_discharge)
        if self.clearance_stage:
            queryset = queryset.filter(clearance_stage=self.clearance_stage)
        if self.importer_client:
            queryset = queryset.filter(importer_client_id=int(self.importer_client))
        return queryset

    def matches_triage(self, triage: ShipmentTriage) -> bool:
        """The triage bucket, evaluated on a computed triage."""
        if self.status == "missing_paperwork":
            return triage.missing_paperwork
        if self.status == "data_mismatches":
            return triage.unresolved_mismatch_count > 0
        if self.status == "demurrage_risk":
            return triage.demurrage_risk
        if self.status == "ready_to_lodge":
            return triage.ready_to_lodge
        return True


@dataclass(frozen=True)
class PageRequest:
    number: int
    size: int

    @classmethod
    def parse(cls, params: Any) -> PageRequest:
        raw_size = str(params.get("page_size", DEFAULT_PAGE_SIZE) or DEFAULT_PAGE_SIZE)
        try:
            size = int(raw_size)
        except (TypeError, ValueError) as exc:
            raise ValidationError({"page_size": "page_size must be a whole number."}) from exc
        if size not in PAGE_SIZES:
            raise ValidationError(
                {"page_size": f"page_size must be one of: {', '.join(map(str, PAGE_SIZES))}"}
            )

        raw_page = str(params.get("page", 1) or 1)
        try:
            number = int(raw_page)
        except (TypeError, ValueError) as exc:
            raise ValidationError({"page": "page must be a whole number."}) from exc
        if number < 1:
            raise ValidationError({"page": "page must be 1 or greater."})
        return cls(number=number, size=size)


def paginate(rows: list[Shipment], page: PageRequest) -> dict[str, Any]:
    """Slice one page and describe it the way the table footer needs."""
    paginator = Paginator(rows, page.size)
    try:
        current = paginator.page(page.number)
    except EmptyPage:
        current = paginator.page(paginator.num_pages or 1)
    start = (current.number - 1) * page.size + 1 if current.object_list else 0
    end = start + len(current.object_list) - 1 if current.object_list else 0
    return {
        "items": list(current.object_list),
        "count": paginator.count,
        "page": current.number,
        "page_size": page.size,
        "total_pages": paginator.num_pages,
        "showing_from": start,
        "showing_to": end,
    }
