#!/usr/bin/env python
"""Seed a development database with a demo agency, its people, and four packets.

This is demo data for a local dev database, not a fixture of the product: every
value below is a plausible Kenyan import packet written so each screen has
something real to show — a packet that clears, a packet with a live conflict, a
packet the KRA pre-flight blocks, and a packet still in flight. Nothing is invented at
read time: the PINs, HS codes and container numbers are the same kind of value
the extractor reads off a real document, and every field here arrives by the
ordinary path —
a PDF goes in through `save_uploaded_document`, the audit runs through
`run_check_for_shipment`, and the pre-flight through `run_preflight`.

Usage:
    python manage.py migrate            # once, on a fresh db.sqlite3
    python scripts/seed_demo_data.py

Re-running deletes and rebuilds the four packets it owns
(`SHP-2026-0001`…`SHP-2026-0004`), so reviewer work on those four is lost; it
never touches any other reference.
"""

from __future__ import annotations

import os
import sys

import django
from django.core.files.uploadedfile import SimpleUploadedFile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")
django.setup()

from django.contrib.auth import get_user_model  # noqa: E402

from apps.accounts.models import ImporterClient, UserProfile, Workspace  # noqa: E402
from apps.accounts.services import create_workspace_for_user  # noqa: E402
from apps.documents.services.upload import save_uploaded_document  # noqa: E402
from apps.landed_cost.services.valuation import (  # noqa: E402
    compute,
    save_shipment_valuation,
)
from apps.portal.models import ClientPortalLink  # noqa: E402
from apps.shipments.models import (  # noqa: E402
    ClearanceStage,
    PreflightRun,
    Shipment,
)
from apps.shipments.services.orchestration import run_check_for_shipment  # noqa: E402
from apps.shipments.services.preflight import run_preflight  # noqa: E402

WORKSPACE_NAME = "Coast Customs"
KRA_PIN = "P051234567X"
IMPORTER_NAME = "Nairobi Retail Ltd"
IMPORTER_PIN = "P051234567X"

PASSWORDS = {"clerk": "coast-2026-clerk", "wafula": "coast-2026-wafula"}


# --------------------------------------------------------------------- PDFs
def pdf_bytes(page_texts: list[list[str]]) -> bytes:
    """A minimal text PDF — the same builder the extraction tests use."""

    def escape(value: str) -> str:
        return value.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")

    objects: list[bytes] = []
    count = len(page_texts)
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{5 + 2 * index} 0 R" for index in range(count))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {count} >>".encode())
    objects.append(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    )
    for index, lines in enumerate(page_texts):
        stream = (
            "BT /F1 10 Tf 40 700 Td 14 TL\n"
            + "".join(f"({escape(line)}) Tj T*\n" for line in lines)
            + "ET"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream".encode())
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> "
                f"/MediaBox [0 0 612 792] /Contents {4 + 2 * index} 0 R >>"
            ).encode()
        )
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n" f"{xref_at}\n%%EOF\n"
    ).encode()
    return bytes(out)


def documents_for(*, invoice_no: str, hs_code: str, value: str, container: str) -> dict:
    """The five mandatory documents plus an IDF, all agreeing with each other."""
    return {
        "commercial_invoice": [
            [
                f"Invoice Number: {invoice_no}",
                "Invoice Date: 2026-12-01",
                "Incoterm: FOB",
                "Currency: USD",
                "Shipper: Acme Traders Ltd",
                "Consignee: Nairobi Retail Ltd",
                "Product Name: Control panels",
                f"HS Code: {hs_code}",
                "Quantity: 10",
                "Unit Price: 2.50",
                "Gross Weight: 110 KG",
                "Freight: 5.00",
                f"Total: {value}",
            ]
        ],
        "packing_list": [
            [
                f"Packing List Number: PL-{invoice_no.split('-')[-1]}",
                "Product Name: Control panels",
                f"HS Code: {hs_code}",
                "Quantity: 10",
                "Gross Weight: 110 KG",
                "Packages: 2",
            ]
        ],
        "bill_of_lading": [
            [
                f"Bill of Lading Number: {container}",
                "Shipper: Acme Traders Ltd",
                "Consignee: Nairobi Retail Ltd",
                "Product Name: Control panels",
                f"Container Number: {container}",
                "Gross Weight: 110 KG",
                "Prepaid/Collect: prepaid",
            ]
        ],
        "export_declaration": [
            [
                f"Export Declaration Number: EXP-{invoice_no.split('-')[-1]}",
                "Product Name: Control panels",
                f"HS Code: {hs_code}",
                "Quantity: 10",
                "Currency: USD",
                "Gross Weight: 110 KG",
                f"Total: {value}",
            ]
        ],
        "freight_invoice": [
            [
                f"Freight Invoice Number: FI-{invoice_no.split('-')[-1]}",
                "Currency: USD",
                "Freight: 5.00",
                "Total: 5.00",
            ]
        ],
        "idf_permit": [
            [
                "IDF Number: IDF-2026-000123",
                "Importer Name: Nairobi Retail Ltd",
                "Product Name: Control panels",
                f"HS Code: {hs_code}",
            ]
        ],
    }


VALUATION = {
    "currency": "USD",
    "incoterm": "FOB",
    "freight": "5.00",
    "insurance": "1.00",
    "exchange_rate": "129.500000",
    "rate_source": "CBK",
    "rate_date": "2026-12-20",
    "lines": [
        {
            "description": "Control panels",
            "quantity": "10",
            "unit": "pcs",
            "unit_price": "2.50",
            "hs_code": "8537100000",
            "non_excisable": True,
        }
    ],
}


# ------------------------------------------------------------------- people
def ensure_people():
    User = get_user_model()
    owner = User.objects.filter(username="clerk").first()
    if owner is None:
        owner = User.objects.create_user(
            username="clerk",
            email="clerk@agency.co.ke",
            password=PASSWORDS["clerk"],
            first_name="Amina",
            last_name="Otieno",
        )
    else:
        owner.set_password(PASSWORDS["clerk"])
        owner.save(update_fields=["password"])

    workspace = Workspace.objects.filter(name=WORKSPACE_NAME).first()
    if workspace is None:
        workspace = create_workspace_for_user(owner, WORKSPACE_NAME)
    workspace.kra_pin = KRA_PIN
    workspace.save(update_fields=["kra_pin"])
    profile, _ = UserProfile.objects.get_or_create(user=owner)
    profile.default_workspace = workspace
    profile.company_name = "Coast Customs Agency"
    profile.save()

    clerk = User.objects.filter(username="wafula").first()
    if clerk is None:
        clerk = User.objects.create_user(
            username="wafula",
            email="wafula@example.co.ke",
            password=PASSWORDS["wafula"],
            first_name="Peter",
            last_name="Wafula",
        )
    else:
        clerk.set_password(PASSWORDS["wafula"])
        clerk.save(update_fields=["password"])
    from apps.accounts.models import WorkspaceMembership

    WorkspaceMembership.objects.get_or_create(
        workspace=workspace,
        user=clerk,
        defaults={"role": WorkspaceMembership.Role.MEMBER},
    )
    clerk_profile, _ = UserProfile.objects.get_or_create(user=clerk)
    clerk_profile.default_workspace = workspace
    clerk_profile.save()

    importer, _ = ImporterClient.objects.get_or_create(
        workspace=workspace,
        name=IMPORTER_NAME,
        defaults={"tax_id": IMPORTER_PIN, "created_by": owner},
    )
    importer.tax_id = IMPORTER_PIN
    importer.is_active = True
    importer.save(update_fields=["tax_id", "is_active"])
    return owner, clerk, workspace, importer


# ------------------------------------------------------------------ packets
def rebuild_shipment(
    *,
    reference: str,
    workspace: Workspace,
    importer: ImporterClient,
    owner,
    documents: dict,
    bill_number: str,
    valuation: dict | None,
    stage: str = ClearanceStage.PACKET_RECEIVED,
    ata_date: str | None = None,
    daily_rate: str | None = None,
    free_days: int = 4,
    run_preflight_now: bool = True,
) -> Shipment:
    Shipment.objects.filter(reference=reference).delete()
    shipment = Shipment.objects.create(
        reference=reference,
        importer_name=IMPORTER_NAME,
        importer_client=importer,
        workspace=workspace,
        transport_mode="sea",
        port_of_loading="CNSHA",
        port_of_discharge="KEMBA",
        bill_or_awb_number=bill_number,
        incoterm="FOB",
        clearance_stage=stage,
        ata_date=ata_date,
        daily_demurrage_rate=daily_rate,
        free_days_allowed=free_days,
        created_by=owner,
    )
    for document_type, pages in documents.items():
        save_uploaded_document(
            shipment,
            document_type,
            SimpleUploadedFile(
                f"{document_type}.pdf", pdf_bytes(pages), content_type="application/pdf"
            ),
            uploaded_by=owner,
        )
    run_check_for_shipment(shipment)
    if valuation is not None:
        request, result = compute(dict(valuation))
        save_shipment_valuation(shipment, request, result, actor=owner)
    if run_preflight_now:
        run_preflight(shipment, actor=owner)
    return shipment


def main() -> int:
    owner, clerk, workspace, importer = ensure_people()
    print(f"workspace {workspace.pk} {workspace.name!r} PIN {workspace.kra_pin}")
    print(f"users: clerk (owner), wafula (clerk) — passwords {PASSWORDS}")

    # 1. A packet with a live conflict: the invoice and the packing list disagree
    #    on quantity, so the audit has an open finding and the queue has a row.
    conflict_docs = documents_for(
        invoice_no="INV-2026-0001", hs_code="8537100000", value="25.00", container="MSKU9048211"
    )
    conflict_docs["packing_list"][0][3] = "Quantity: 12"
    masquerade = rebuild_shipment(
        reference="SHP-2026-0001",
        bill_number="MSKU9048211",
        workspace=workspace,
        importer=importer,
        owner=owner,
        documents=conflict_docs,
        valuation=VALUATION,
        ata_date="2026-12-20",
        daily_rate="1250.00",
    )
    print(f"  {masquerade.reference}: quantity conflict, ATA set, demurrage accruing")

    # 2. The clean packet: everything agrees, the pre-flight is clear, and a
    #    client portal link is live.
    clean = rebuild_shipment(
        reference="SHP-2026-0002",
        bill_number="MSCU1234566",
        workspace=workspace,
        importer=importer,
        owner=owner,
        documents=documents_for(
            invoice_no="INV-2026-0002",
            hs_code="8537100000",
            value="25.00",
            container="MSCU1234566",
        ),
        valuation=VALUATION,
        stage=ClearanceStage.VERIFIED,
        ata_date="2026-12-22",
        daily_rate="1250.00",
        free_days=7,
    )
    link = ClientPortalLink.active_for(clean)
    if link is None:
        link = ClientPortalLink.objects.create(shipment=clean, created_by=owner)
    print(f"  {clean.reference}: clear — portal token {link.token}")

    # 3. The packet KRA pre-flight blocks: a nine-digit HS code and a container
    #    number whose check digit is wrong.
    blocked_docs = documents_for(
        invoice_no="INV-2026-0003", hs_code="853710001", value="25.00", container="MSKU9048210"
    )
    blocked = rebuild_shipment(
        reference="SHP-2026-0003",
        bill_number="MSKU9048210",
        workspace=workspace,
        importer=importer,
        owner=owner,
        documents=blocked_docs,
        valuation=VALUATION,
    )
    report = PreflightRun.objects.filter(shipment=blocked).first()
    print(f"  {blocked.reference}: pre-flight {report.overall_status if report else 'not run'}")

    # 4. A packet still arriving: invoice and packing list only, no valuation.
    partial_docs = documents_for(
        invoice_no="INV-2026-0004", hs_code="8537100000", value="25.00", container="TGHU1234567"
    )
    partial = rebuild_shipment(
        reference="SHP-2026-0004",
        bill_number="TGHU1234567",
        workspace=workspace,
        importer=importer,
        owner=owner,
        documents={key: partial_docs[key] for key in ("commercial_invoice", "packing_list")},
        valuation=None,
        run_preflight_now=False,
    )
    print(f"  {partial.reference}: paperwork outstanding, no valuation, no pre-flight")

    print("\nready: http://127.0.0.1:4173  (log in as clerk)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
