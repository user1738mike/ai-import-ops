"""What an importer is allowed to see, and how it is put into words.

The portal is the one surface an outsider can read, so its payload is built here
rather than by trimming the agent serializers. Nothing internal — reviewer
identities, override reasons, duty rates, rule output, exchange-rate sources —
can leak by being forgotten in an exclude list, because it is never selected.
"""

from __future__ import annotations

from typing import Any

from apps.compliance.services.status import shipment_status_payload
from apps.documents.models import Document
from apps.documents.taxonomy import DOCUMENT_TYPE_LABELS
from apps.landed_cost.models import LandedCostValuation
from apps.portal.models import AgentNotification, ClientPortalLink
from apps.shipments.models import CheckRun, ClearanceEvent, Shipment
from apps.shipments.services.milestones import STAGE_LABELS, STAGE_ORDER

TRANSPORT_MODE_LABELS = {
    "sea": "Sea freight",
    "air": "Air freight",
    "road": "Road",
    "rail": "Rail",
}

# One sentence per stage: the timeline the importer reads, without the actor,
# the free-text note, or anything else the clerk wrote for colleagues.
STAGE_SENTENCES: dict[str, str] = {
    "packet_received": "Your document packet reached your agent.",
    "verified": "Your documents were checked against each other and verified.",
    "entry_lodged": "Your entry was lodged with customs.",
    "duties_paid": "Duties and taxes were paid.",
    "customs_release": "Customs released the goods.",
    "gate_out": "The goods left the port.",
}

# The numbers a client may see, in reading order. Deliberately a whitelist: the
# frozen totals snapshot carries per-line rates and engine flags as well, and
# none of those belong on a shareable page.
COST_FIGURES: tuple[tuple[str, str], ...] = (
    ("fob", "Goods value (FOB)"),
    ("freight", "Freight"),
    ("insurance", "Insurance"),
    ("cif", "CIF value"),
    ("import_duty", "Import duty"),
    ("excise", "Excise"),
    ("idf", "IDF fee"),
    ("rdl", "Railway development levy"),
    ("vat", "VAT"),
    ("clearing_total", "Clearing charges"),
    ("total", "Total landed cost"),
)


def _join_english(items: list[str]) -> str:
    """`a`, `a and b`, `a, b and c` — the way a sentence is written."""
    if len(items) <= 1:
        return items[0] if items else ""
    return ", ".join(items[:-1]) + f" and {items[-1]}"


def document_label(document_type: str) -> str:
    return DOCUMENT_TYPE_LABELS.get(document_type, document_type.replace("_", " "))


def latest_check_run(shipment: Shipment) -> CheckRun | None:
    return (
        CheckRun.objects.filter(shipment=shipment, stale=False)
        .order_by("-checked_at", "-pk")
        .first()
    )


def stage_payload(shipment: Shipment) -> dict[str, Any]:
    """The six-step progress bar, with the dates the importer can see."""
    reached = {
        event.stage: event.occurred_at for event in ClearanceEvent.objects.filter(shipment=shipment)
    }
    current_index = STAGE_ORDER.index(shipment.clearance_stage)
    steps = []
    for index, stage in enumerate(STAGE_ORDER):
        steps.append(
            {
                "value": stage,
                "label": STAGE_LABELS[stage],
                "state": (
                    "done"
                    if index < current_index
                    else "current" if index == current_index else "upcoming"
                ),
                "reached_at": reached.get(stage),
            }
        )
    return {
        "value": shipment.clearance_stage,
        "label": STAGE_LABELS[shipment.clearance_stage],
        "index": current_index,
        "total": len(STAGE_ORDER),
        "steps": steps,
    }


def _checklist(shipment: Shipment) -> list[dict[str, Any]]:
    check_run = latest_check_run(shipment)
    if check_run is None:
        return []
    return [
        item
        for item in shipment_status_payload(shipment, check_run)["missing_document_checklist"]
        if item["missing"]
    ]


def blockers_payload(shipment: Shipment) -> list[dict[str, str]]:
    """One plain-English sentence per thing holding the shipment up."""
    check_run = latest_check_run(shipment)
    if check_run is None:
        return [
            {
                "code": "no_audit",
                "sentence": "Your agent has not checked this packet yet.",
            }
        ]

    status = shipment_status_payload(shipment, check_run)
    blockers: list[dict[str, str]] = []
    for item in status["missing_document_checklist"]:
        if not item["missing"]:
            continue
        label = document_label(item["document_type"]).lower()
        blockers.append(
            {
                "code": f"missing:{item['document_type']}",
                "sentence": f"We are still waiting for your {label}.",
            }
        )
    for document_type in status["unextractable_documents"]:
        blockers.append(
            {
                "code": f"unreadable:{document_type}",
                "sentence": (
                    f"The {document_label(document_type).lower()} we received is a scan with no "
                    "readable text. Please upload a clearer copy."
                ),
            }
        )
    # One sentence for the whole disagreement, not one per finding: the same
    # field can be flagged by several rules, and a client reading fourteen near
    # identical lines learns nothing the grouped sentence does not say.
    fields: list[str] = []
    for discrepancy in status["discrepancies"]:
        if not discrepancy["unresolved"]:
            continue
        field_name = str(discrepancy.get("field_name") or "").replace("_", " ")
        if field_name and field_name not in fields:
            fields.append(field_name)
    if fields:
        blockers.append(
            {
                "code": "documents_disagree",
                "sentence": (
                    f"Your documents disagree about the {_join_english(fields)}. "
                    "Your agent is confirming which one is right."
                ),
            }
        )
    return blockers


def received_documents_payload(shipment: Shipment) -> list[dict[str, Any]]:
    """What the agency holds, in the importer's words. No file paths, no uploader."""
    documents = Document.objects.filter(shipment=shipment).order_by("document_type", "-uploaded_at")
    seen: set[str] = set()
    payload: list[dict[str, Any]] = []
    for document in documents:
        if document.document_type in seen:
            continue
        seen.add(document.document_type)
        payload.append(
            {
                "document_type": document.document_type,
                "label": document_label(document.document_type),
                "uploaded_at": document.uploaded_at,
            }
        )
    return payload


def upload_options_payload(shipment: Shipment) -> list[dict[str, str]]:
    """The types the portal offers: what is missing first, then the rest."""
    missing = [item["document_type"] for item in _checklist(shipment)]
    allowed = list(Document._meta.get_field("document_type").choices)
    ordered = [value for value in missing if value in dict(allowed)]
    ordered += [value for value, _label in allowed if value not in ordered]
    return [{"document_type": value, "label": document_label(value)} for value in ordered]


def landed_cost_payload(shipment: Shipment) -> dict[str, Any] | None:
    """The agent's own valuation, reduced to the numbers a client may read."""
    valuation = LandedCostValuation.objects.filter(shipment=shipment).first()
    if valuation is None:
        return None
    totals = valuation.totals or {}
    figures = [
        {"key": key, "label": label, "amount": totals.get(key)}
        for key, label in COST_FIGURES
        if totals.get(key) not in (None, "")
    ]
    charges = [
        {
            "description": charge.description,
            "currency": charge.currency,
            "amount": f"{charge.amount:.2f}",
        }
        for charge in valuation.clearing_charges.all()
    ]
    return {
        "available": True,
        "currency": valuation.currency,
        "computed_at": valuation.calculated_at,
        "figures": figures,
        "total": totals.get("total"),
        "per_unit": totals.get("per_unit"),
        "charges": charges,
        "note": "Prepared by your agent. Read-only: ask them about any figure.",
    }


def audit_trail_payload(shipment: Shipment) -> list[dict[str, Any]]:
    """The stage log, in sentences, with no actor and no free-text note."""
    events = ClearanceEvent.objects.filter(shipment=shipment).order_by("occurred_at", "pk")
    return [
        {
            "stage": event.stage,
            "label": STAGE_LABELS.get(event.stage, event.stage),
            "sentence": STAGE_SENTENCES.get(event.stage, "A milestone was recorded."),
            "occurred_at": event.occurred_at,
        }
        for event in events
    ]


def questions_payload(shipment: Shipment) -> list[dict[str, Any]]:
    """The conversation so far, so a page reload does not lose the question."""
    return [
        {
            "body": question.body,
            "asked_by_name": question.asked_by_name,
            "created_at": question.created_at,
            "answered_at": question.answered_at,
        }
        for question in shipment.portal_questions.order_by("-created_at", "-pk")[:10]
    ]


def portal_payload(link: ClientPortalLink) -> dict[str, Any]:
    """The whole portal page, built only from client-safe pieces."""
    shipment = link.shipment
    workspace = shipment.workspace
    return {
        "agency": {
            "name": workspace.name if workspace else "Your clearing agent",
            "kra_pin": workspace.kra_pin if workspace else "",
        },
        "shipment": {
            "reference": shipment.reference,
            "importer_name": shipment.importer_name,
            "transport_mode": shipment.transport_mode,
            "transport_mode_label": TRANSPORT_MODE_LABELS.get(
                shipment.transport_mode, shipment.transport_mode
            ),
            "bill_or_awb_number": shipment.bill_or_awb_number,
            "incoterm": shipment.incoterm,
            "port_of_discharge": shipment.port_of_discharge,
            "ata_date": shipment.ata_date,
        },
        "stage": stage_payload(shipment),
        "blockers": blockers_payload(shipment),
        "missing_documents": [
            {
                "document_type": item["document_type"],
                "label": document_label(item["document_type"]),
            }
            for item in _checklist(shipment)
        ],
        "received_documents": received_documents_payload(shipment),
        "upload_options": upload_options_payload(shipment),
        "landed_cost": landed_cost_payload(shipment),
        "audit_trail": audit_trail_payload(shipment),
        "questions": questions_payload(shipment),
        "shared_at": link.created_at,
    }


def notify_agent(
    *,
    shipment: Shipment,
    kind: str,
    title: str,
    body: str = "",
    actor_label: str = "",
) -> AgentNotification:
    """Record one thing the client did, for the header badge to find."""
    return AgentNotification.objects.create(
        workspace=shipment.workspace,
        shipment=shipment,
        kind=kind,
        title=title,
        body=body,
        actor_label=actor_label or shipment.importer_name,
    )
