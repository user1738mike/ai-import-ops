"""The control tower's list, summary, and export share one triage pass.

Triage needs documents, the latest check, and recorded resolutions, none of
which collapse into a single cheap SQL predicate. So the row set is built once
with the relations prefetched, every row is triaged once, the summary is
counted from that list, and the active bucket filters the same list. The list
and the CSV therefore always agree.
"""

from __future__ import annotations

import csv
import io
from dataclasses import asdict
from typing import Any

from apps.shipments.filters import PageRequest, ShipmentFilters, paginate
from apps.shipments.models import Shipment
from apps.shipments.services.triage import ShipmentTriage, summarise, triage_shipment

CSV_COLUMNS = (
    "Reference",
    "Importer",
    "Importer client",
    "B/L or AWB",
    "Transport mode",
    "Port of loading",
    "Port of discharge",
    "Incoterm",
    "Clearance stage",
    "Has check",
    "Mismatches",
    "Unresolved findings",
    "Missing documents",
    "Unextractable documents",
    "Free days allowed",
    "Free days remaining",
    "Days overdue",
    "Free-days status",
    "Ready to lodge",
)


def triaged_rows(queryset) -> list[tuple[Shipment, ShipmentTriage]]:
    """Triage each shipment once, attaching the result for the serializer."""
    rows: list[tuple[Shipment, ShipmentTriage]] = []
    for shipment in queryset:
        triage = triage_shipment(shipment)
        # The serializer prefers this over re-triageing; it keeps the list to
        # one triage per row.
        shipment.triage = triage
        rows.append((shipment, triage))
    return rows


def summary_payload(rows: list[tuple[Shipment, ShipmentTriage]]) -> dict[str, Any]:
    return asdict(summarise([shipment for shipment, _triage in rows]))


def filtered_rows(
    rows: list[tuple[Shipment, ShipmentTriage]],
    filters: ShipmentFilters,
) -> list[Shipment]:
    return [shipment for shipment, triage in rows if filters.matches_triage(triage)]


def list_payload(
    queryset,
    filters: ShipmentFilters,
    page: PageRequest,
) -> tuple[dict[str, Any], list[Shipment]]:
    """Summary + one page of rows for the landing view."""
    rows = triaged_rows(filters.apply(queryset))
    visible = filtered_rows(rows, filters)
    page_meta = paginate(visible, page)
    return (
        {
            "summary": summary_payload(rows),
            "pagination": {
                "count": page_meta["count"],
                "page": page_meta["page"],
                "page_size": page_meta["page_size"],
                "total_pages": page_meta["total_pages"],
                "showing_from": page_meta["showing_from"],
                "showing_to": page_meta["showing_to"],
            },
            "filters": asdict(filters),
        },
        page_meta["items"],
    )


def export_csv(rows: list[tuple[Shipment, ShipmentTriage]]) -> str:
    """The filtered register as CSV, one row per shipment."""
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(CSV_COLUMNS)
    for shipment, triage in rows:
        free = triage.free_days
        writer.writerow(
            [
                shipment.reference,
                shipment.importer_name,
                shipment.importer_client.name if shipment.importer_client_id else "",
                shipment.bill_or_awb_number,
                shipment.transport_mode,
                shipment.port_of_loading,
                shipment.port_of_discharge,
                shipment.incoterm,
                shipment.get_clearance_stage_display(),
                "yes" if triage.has_check else "no",
                triage.mismatch_count,
                triage.unresolved_count,
                "; ".join(triage.missing_document_types),
                "; ".join(triage.unextractable_document_types),
                "" if free is None or free.free_days_allowed is None else free.free_days_allowed,
                (
                    ""
                    if free is None or free.free_days_remaining is None
                    else free.free_days_remaining
                ),
                "" if free is None else free.days_overdue,
                "" if free is None else free.status,
                "yes" if triage.ready_to_lodge else "no",
            ]
        )
    return buffer.getvalue()
