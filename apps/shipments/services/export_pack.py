"""The export entry pack: readiness gates and the three downloadable artefacts.

Downloads are gated by the same facts the reviewer sees: no unresolved
discrepancy, every mandatory document present and readable, and a saved
valuation. Nothing here recomputes money — the pack renders the persisted
valuation and the persisted check, so a download can never contradict the
screen that produced it.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from apps.compliance.services.status import shipment_status_payload
from apps.landed_cost.models import LandedCostValuation
from apps.landed_cost.serializers import LandedCostValuationSerializer
from apps.shipments.models import CheckRun, PreflightStatus, Shipment
from apps.shipments.services.milestones import milestone_payload
from apps.shipments.services.preflight import latest_preflight

EXPORT_CSV = "customs_entry_csv"
EXPORT_AUDIT = "audit_report"
EXPORT_COST = "cost_summary"


class ExportBlocked(Exception):
    """The pack cannot be produced yet; ``blockers`` says why."""

    def __init__(self, blockers: list[dict[str, str]]):
        super().__init__("The export pack has blockers.")
        self.blockers = blockers


def _latest_check_run(shipment: Shipment) -> CheckRun | None:
    return (
        CheckRun.objects.filter(shipment=shipment, stale=False)
        .order_by("-checked_at", "-pk")
        .first()
    )


def _valuation(shipment: Shipment) -> LandedCostValuation | None:
    return LandedCostValuation.objects.filter(shipment=shipment).first()


def export_readiness(shipment: Shipment) -> dict[str, Any]:
    """Three gates plus the per-artefact download list."""
    check_run = _latest_check_run(shipment)
    blockers: list[dict[str, str]] = []
    gates: list[dict[str, Any]] = []

    if check_run is None:
        blockers.append(
            {
                "code": "no_check",
                "message": "Run the document audit before exporting the entry pack.",
            }
        )
        gates.append(
            {
                "key": "discrepancies",
                "label": "Critical discrepancies resolved",
                "passed": False,
                "detail": "The packet has never been audited.",
            }
        )
        gates.append(
            {
                "key": "documents",
                "label": "Mandatory documents complete",
                "passed": False,
                "detail": "The packet has never been audited.",
            }
        )
    else:
        status_payload = shipment_status_payload(shipment, check_run)
        unresolved = [item for item in status_payload["discrepancies"] if item["unresolved"]]
        for item in unresolved:
            blockers.append(
                {
                    "code": f"discrepancy:{item['finding_key']}",
                    "message": item["message"],
                }
            )
        missing = [
            item["document_type"]
            for item in status_payload["missing_document_checklist"]
            if item["missing"]
        ]
        for document_type in missing:
            blockers.append(
                {
                    "code": f"missing_document:{document_type}",
                    "message": f"{document_type} is still missing from the packet.",
                }
            )
        for document_type in status_payload["unextractable_documents"]:
            blockers.append(
                {
                    "code": f"unextractable:{document_type}",
                    "message": f"{document_type} has no readable text.",
                }
            )
        gates.append(
            {
                "key": "discrepancies",
                "label": "Critical discrepancies resolved",
                "passed": not unresolved,
                "detail": (
                    "No unresolved cross-document finding."
                    if not unresolved
                    else f"{len(unresolved)} unresolved finding(s)."
                ),
            }
        )
        gates.append(
            {
                "key": "documents",
                "label": "Mandatory documents complete",
                "passed": not missing and not status_payload["unextractable_documents"],
                "detail": (
                    "Every mandatory document is present and readable."
                    if not missing and not status_payload["unextractable_documents"]
                    else (
                        "Missing: " + ", ".join(missing)
                        if missing
                        else "Unreadable extractions remain."
                    )
                ),
            }
        )

    valuation = _valuation(shipment)
    gates.append(
        {
            "key": "valuation",
            "label": "Valuation saved",
            "passed": valuation is not None,
            "detail": (
                f"Saved {valuation.calculated_at:%Y-%m-%d %H:%M}."
                if valuation is not None
                else "Calculate and save the landed cost first."
            ),
        }
    )
    if valuation is None:
        blockers.append(
            {
                "code": "no_valuation",
                "message": "No saved landed-cost valuation for this shipment.",
            }
        )

    # The KRA pre-flight is the last gate: a packet nobody pre-flighted, or one
    # whose pre-flight found a blocker, cannot produce an entry pack. Warnings do
    # not close the gate — they are judgements the clerk may accept — but they are
    # printed beside it.
    preflight = latest_preflight(shipment)
    preflight_status = preflight.overall_status if preflight else None
    if preflight is None:
        gates.append(
            {
                "key": "preflight",
                "label": "KRA pre-flight clear",
                "passed": False,
                "detail": "The KRA pre-flight has not run.",
            }
        )
        blockers.append(
            {
                "code": "preflight_not_run",
                "message": "Run the KRA pre-flight before exporting the entry pack.",
            }
        )
    else:
        preflight_blockers = list((preflight.result or {}).get("blockers", []))
        warnings = len((preflight.result or {}).get("warnings", []))
        for item in preflight_blockers:
            blockers.append(
                {
                    "code": f"preflight:{item.get('check', 'blocker')}",
                    "message": item.get("message", "A KRA pre-flight blocker is open."),
                }
            )
        gates.append(
            {
                "key": "preflight",
                "label": "KRA pre-flight clear",
                "passed": preflight.overall_status != PreflightStatus.BLOCKED,
                "detail": (
                    "No pre-flight blocker."
                    if preflight.overall_status == PreflightStatus.CLEAR
                    else (
                        f"{len(preflight_blockers)} pre-flight blocker(s)."
                        if preflight.overall_status == PreflightStatus.BLOCKED
                        else f"{warnings} pre-flight warning(s), no blocker."
                    )
                ),
            }
        )

    ready = all(gate["passed"] for gate in gates)
    return {
        "shipment_id": shipment.pk,
        "reference": shipment.reference,
        "ready": ready,
        "blockers": blockers,
        "gates": gates,
        "check_rules_version": check_run.rules_version if check_run else None,
        "checked_at": check_run.checked_at if check_run else None,
        "preflight_status": preflight_status,
        "preflight_checked_at": preflight.created_at if preflight else None,
        "generated_at": _now_iso(),
        "downloads": [
            {
                "key": EXPORT_CSV,
                "label": "Customs entry declaration data",
                "format": "CSV",
                "url": f"/api/shipments/{shipment.pk}/export/csv/",
                "enabled": ready,
            },
            {
                "key": EXPORT_AUDIT,
                "label": "Compliance & audit trail report",
                "format": "JSON",
                "url": f"/api/shipments/{shipment.pk}/export/audit-report/",
                "enabled": ready,
            },
            {
                "key": EXPORT_COST,
                "label": "Importer landed-cost quote summary",
                "format": "CSV",
                "url": f"/api/shipments/{shipment.pk}/export/cost-summary/",
                "enabled": ready,
            },
        ],
    }


def _documents_detail(missing: list[str], status_payload: dict[str, Any]) -> str:
    if missing:
        return "Missing: " + ", ".join(missing) + "."
    if status_payload["unextractable_documents"]:
        return "Unreadable extractions remain."
    return "Every mandatory document is present and readable."


def _now_iso() -> str:
    from django.utils import timezone

    return timezone.now().isoformat()


def _ensure_ready(shipment: Shipment) -> LandedCostValuation:
    readiness = export_readiness(shipment)
    if not readiness["ready"]:
        raise ExportBlocked(readiness["blockers"])
    valuation = _valuation(shipment)
    if valuation is None:  # pragma: no cover - readiness already checked this
        raise ExportBlocked([{"code": "no_valuation", "message": "No saved valuation."}])
    return valuation


def customs_entry_csv(shipment: Shipment) -> str:
    """Declaration data: header block plus one row per valued invoice line."""
    valuation = _ensure_ready(shipment)
    check_run = _latest_check_run(shipment)
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["Customs entry declaration data", shipment.reference])
    writer.writerow(["Importer", shipment.importer_name])
    writer.writerow(["B/L or AWB", shipment.bill_or_awb_number])
    writer.writerow(["Transport mode", shipment.transport_mode])
    writer.writerow(["Incoterm", valuation.incoterm])
    writer.writerow(["Port of loading", shipment.port_of_loading])
    writer.writerow(["Port of discharge", shipment.port_of_discharge])
    writer.writerow(["Invoice currency", valuation.currency])
    writer.writerow(["Exchange rate", valuation.exchange_rate or ""])
    writer.writerow(["Rate source", valuation.rate_source])
    writer.writerow(["Rate date", valuation.rate_date or ""])
    writer.writerow(["Rules version", check_run.rules_version if check_run else ""])
    writer.writerow(["Valuation saved at", valuation.calculated_at.isoformat()])
    writer.writerow([])
    writer.writerow(
        [
            "Line",
            "Item description",
            "HS code",
            "HS description",
            "Quantity",
            "Unit",
            "Unit price",
            "Line FOB",
            "CIF share",
            "Import duty",
            "Excise",
            "Duty rate",
            "Excise rate",
            "Taxes total",
        ]
    )
    for line in valuation.lines.all():
        writer.writerow(
            [
                line.line_number,
                line.description,
                line.hs_code,
                line.hs_description,
                line.quantity,
                line.unit,
                line.unit_price,
                line.line_fob,
                line.cif_share,
                line.import_duty,
                line.excise,
                line.duty_rate,
                line.excise_rate,
                line.taxes_total,
            ]
        )
    totals = valuation.totals or {}
    writer.writerow([])
    writer.writerow(["Totals (invoice currency)", valuation.currency])
    for key in (
        "fob",
        "freight",
        "insurance",
        "cif",
        "import_duty",
        "excise",
        "idf",
        "rdl",
        "vat",
        "clearing_total",
        "total",
        "per_unit",
    ):
        writer.writerow([key.replace("_", " ").title(), totals.get(key, "")])
    kes = totals.get("kes")
    if kes:
        writer.writerow([])
        writer.writerow(["Totals (KES)", kes.get("exchange_rate")])
        for key in (
            "cif",
            "import_duty",
            "excise",
            "idf",
            "rdl",
            "vat",
            "clearing_total",
            "total",
            "per_unit",
        ):
            writer.writerow([f"KES {key.replace('_', ' ').title()}", kes.get(key, "")])
    return buffer.getvalue()


def cost_summary_csv(shipment: Shipment) -> str:
    """The statutory waterfall as a quote summary, invoice currency and KES."""
    valuation = _ensure_ready(shipment)
    totals = valuation.totals or {}
    kes = totals.get("kes") or {}
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["Importer landed-cost quote summary", shipment.reference])
    writer.writerow(["Importer", shipment.importer_name])
    writer.writerow(["Currency", valuation.currency])
    writer.writerow(["Exchange rate", valuation.exchange_rate or ""])
    writer.writerow(["Rate source", valuation.rate_source])
    writer.writerow(["Rate date", valuation.rate_date or ""])
    writer.writerow(["Valuation saved at", valuation.calculated_at.isoformat()])
    writer.writerow([])
    writer.writerow(["Step", "Invoice currency", "KES"])
    steps = [
        ("FOB", "fob", None),
        ("Freight", "freight", None),
        ("Insurance", "insurance", None),
        ("CIF customs value", "cif", "cif"),
        ("Import duty (EAC CET)", "import_duty", "import_duty"),
        ("Excise duty", "excise", "excise"),
        ("IDF (2.5% CIF, min KES 5,000)", "idf", "idf"),
        ("RDL (2.0% CIF)", "rdl", "rdl"),
        ("Import VAT (16%)", "vat", "vat"),
        ("Clearing & disbursement lines", "clearing_total", "clearing_total"),
        ("Total landed cost", "total", "total"),
        ("Effective landed cost per unit", "per_unit", "per_unit"),
    ]
    for label, invoice_key, kes_key in steps:
        writer.writerow(
            [label, totals.get(invoice_key, ""), kes.get(kes_key, "") if kes_key else ""]
        )
    for charge in valuation.clearing_charges.all():
        writer.writerow(
            [f"Clearing line: {charge.description}", f"{charge.currency} {charge.amount}", ""]
        )
    return buffer.getvalue()


def audit_report(shipment: Shipment) -> str:
    """Everything a dispute needs, as one JSON document."""
    valuation = _ensure_ready(shipment)
    check_run = _latest_check_run(shipment)
    report = {
        "report": "compliance_audit_trail",
        "generated_at": _now_iso(),
        "shipment": {
            "id": shipment.pk,
            "reference": shipment.reference,
            "importer_name": shipment.importer_name,
            "bill_or_awb_number": shipment.bill_or_awb_number,
            "transport_mode": shipment.transport_mode,
            "incoterm": shipment.incoterm,
            "port_of_loading": shipment.port_of_loading,
            "port_of_discharge": shipment.port_of_discharge,
            "clearance_stage": shipment.clearance_stage,
            "created_at": shipment.created_at.isoformat(),
        },
        "check": (
            {
                "rules_version": check_run.rules_version,
                "checked_at": check_run.checked_at.isoformat(),
                "passed": check_run.passed,
                "document_set_hash": check_run.document_set_hash,
                "result": check_run.result,
            }
            if check_run
            else None
        ),
        "status": (shipment_status_payload(shipment, check_run) if check_run is not None else None),
        "documents": [
            {
                "id": document.pk,
                "document_type": document.document_type,
                "original_filename": document.original_filename,
                "file_hash": document.file_hash,
                "uploaded_at": document.uploaded_at.isoformat(),
                "extraction_runs": [
                    {
                        "id": run.pk,
                        "extractor_used": run.extractor_used,
                        "created_at": run.created_at.isoformat(),
                        "fields": run.fields,
                        "errors": run.errors,
                    }
                    for run in document.extraction_runs.all()
                ],
                "field_verifications": [
                    {
                        "field_name": review.field_name,
                        "status": review.status,
                        "extracted_value": review.extracted_value,
                        "verified_value": review.verified_value,
                        "unit": review.unit,
                        "reason": review.reason,
                        "reviewed_by": (
                            review.reviewed_by.username if review.reviewed_by else None
                        ),
                        "reviewed_at": review.reviewed_at.isoformat(),
                        "source_page_number": review.source_page_number,
                        "source_snippet": review.source_snippet,
                    }
                    for review in document.field_verifications.all()
                ],
            }
            for document in shipment.documents.all()
        ],
        "discrepancy_resolutions": [
            {
                "finding_key": resolution.finding_key,
                "resolution_action": resolution.resolution_action,
                "accepted_document": resolution.accepted_document,
                "reason": resolution.reason,
                "resolved_by": (
                    resolution.resolved_by.username if resolution.resolved_by else None
                ),
                "resolved_at": resolution.resolved_at.isoformat(),
            }
            for resolution in shipment.discrepancy_resolutions.all()
        ],
        "milestones": milestone_payload(shipment),
        "valuation": LandedCostValuationSerializer(valuation).data,
    }
    return json.dumps(report, default=str, indent=2)
