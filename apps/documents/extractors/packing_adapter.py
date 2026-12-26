"""Deterministic packing-list adapter: page text -> Block 1 schema."""

from __future__ import annotations

from decimal import Decimal

from apps.documents.extractors.parsing import PageTexts, decimal_field
from apps.documents.schemas import PackingList, PackingListItem, SourceCitation

DETERMINISTIC_CONFIDENCE = Decimal("1")

_PACKING_LIST_NUMBER = r"Packing List Number:\s*(\S+)"
_REFERENCED_INVOICES = r"Invoices?:\s*(.+)"
_ITEM = r"P\|(\d+)\|([\d.,]+)\|([\d.,]+)"
_PACKAGES = r"Packages:\s*(\d+)"
_NET = r"Net weight:\s*([\d.,]+)"
_GROSS = r"Gross weight:\s*([\d.,]+)"
_CBM = r"CBM:\s*([\d.,]+)"


def parse_packing_list(pages: list[str], document_id: str) -> PackingList:
    """Parse page texts into a PackingList with per-field citations."""
    text = PageTexts(pages)

    def cite(page: int) -> SourceCitation:
        return SourceCitation(
            document_id=document_id,
            page=page,
            confidence=DETERMINISTIC_CONFIDENCE,
        )

    packing_number, packing_page = text.find(_PACKING_LIST_NUMBER, "packing_list_number")
    invoices_raw, invoices_page = text.find(_REFERENCED_INVOICES, "referenced_invoice_numbers")
    referenced = [token.strip() for token in invoices_raw.split(",") if token.strip()]

    items: list[PackingListItem] = []
    for groups, page in text.find_all(_ITEM, "packing item"):
        package_count_raw, net_raw, gross_raw = groups
        items.append(
            PackingListItem(
                package_count=int(package_count_raw),
                net_weight=decimal_field(net_raw, "net_weight", page, document_id),
                gross_weight=decimal_field(gross_raw, "gross_weight", page, document_id),
                citations={
                    "net_weight": cite(page),
                    "gross_weight": cite(page),
                },
            )
        )

    packages_raw, packages_page = text.find(_PACKAGES, "total_packages")
    net_raw, net_page = text.find(_NET, "total_net_weight")
    gross_raw, gross_page = text.find(_GROSS, "total_gross_weight")

    packing = PackingList(
        packing_list_number=packing_number,
        referenced_invoice_numbers=referenced,
        items=items,
        total_packages=int(packages_raw),
        total_net_weight=decimal_field(net_raw, "total_net_weight", net_page, document_id),
        total_gross_weight=decimal_field(gross_raw, "total_gross_weight", gross_page, document_id),
        citations={
            "packing_list_number": cite(packing_page),
            "referenced_invoice_numbers": cite(invoices_page),
            "total_packages": cite(packages_page),
            "total_net_weight": cite(net_page),
            "total_gross_weight": cite(gross_page),
        },
    )

    try:
        cbm_raw, cbm_page = text.find(_CBM, "total_cbm")
    except Exception:
        return packing
    packing.total_cbm = decimal_field(cbm_raw, "total_cbm", cbm_page, document_id)
    packing.citations["total_cbm"] = cite(cbm_page)
    return packing
