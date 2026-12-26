"""Deterministic commercial-invoice adapter: page text -> Block 1 schema."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from apps.documents.extractors.parsing import PageTexts, decimal_field
from apps.documents.schemas import (
    CommercialInvoice,
    CommercialInvoiceLine,
    SourceCitation,
)

# Deterministic parser: every extracted value is fully trusted.
DETERMINISTIC_CONFIDENCE = Decimal("1")

_INVOICE_NUMBER = r"Invoice Number:\s*(\S+)"
_INVOICE_DATE = r"Invoice Date:\s*(\d{4}-\d{2}-\d{2})"
_INCOTERM = r"Incoterm:\s*([A-Za-z]{3})"
_CURRENCY = r"Currency:\s*([A-Z]{3})"
_SELLER = r"Seller:\s*(.+)"
_BUYER = r"Buyer:\s*(.+)"
_LINE = r"L(\d+)\|([^|]+)\|HS (\d{10})\|(\d+(?:\.\d+)?) ([A-Z]+) " r"x (\d+(?:\.\d+)?) = ([\d.,]+)"
_TOTALS = {
    "subtotal": r"Subtotal:\s*([\d.,]+)",
    "freight": r"Freight:\s*([\d.,]+)",
    "insurance": r"Insurance:\s*([\d.,]+)",
    "other_charges": r"Other charges:\s*([\d.,]+)",
    "total": r"Total:\s*([\d.,]+)",
}


def parse_invoice(pages: list[str], document_id: str) -> CommercialInvoice:
    """Parse page texts into a CommercialInvoice with per-field citations."""
    text = PageTexts(pages)

    def cite(page: int) -> SourceCitation:
        return SourceCitation(
            document_id=document_id,
            page=page,
            confidence=DETERMINISTIC_CONFIDENCE,
        )

    invoice_number, invoice_page = text.find(_INVOICE_NUMBER, "invoice_number")
    date_raw, date_page = text.find(_INVOICE_DATE, "issue_date")
    issue_date = date.fromisoformat(date_raw)
    incoterm, incoterm_page = text.find(_INCOTERM, "incoterm")
    currency, currency_page = text.find(_CURRENCY, "currency")
    seller_name, seller_page = text.find(_SELLER, "seller.name")
    buyer_name, buyer_page = text.find(_BUYER, "buyer.name")

    lines: list[CommercialInvoiceLine] = []
    for groups, page in text.find_all(_LINE, "invoice line"):
        (
            line_number,
            product_name,
            hs_code,
            quantity_raw,
            unit,
            unit_price_raw,
            line_total_raw,
        ) = groups
        lines.append(
            CommercialInvoiceLine(
                line_number=int(line_number),
                product_name=product_name.strip(),
                hs_code=hs_code,
                quantity=decimal_field(quantity_raw, "quantity", page, document_id),
                unit=unit,
                unit_price=decimal_field(unit_price_raw, "unit_price", page, document_id),
                line_total=decimal_field(line_total_raw, "line_total", page, document_id),
                citations={
                    "hs_code": cite(page),
                    "line_total": cite(page),
                },
            )
        )

    money: dict[str, Decimal] = {}
    money_pages: dict[str, int] = {}
    for field_name, pattern in _TOTALS.items():
        raw, page = text.find(pattern, field_name)
        money[field_name] = decimal_field(raw, field_name, page, document_id)
        money_pages[field_name] = page

    return CommercialInvoice(
        invoice_number=invoice_number,
        issue_date=issue_date,
        currency=currency,
        incoterm=incoterm,
        seller={"name": seller_name.strip()},
        buyer={"name": buyer_name.strip()},
        lines=lines,
        subtotal=money["subtotal"],
        freight=money["freight"],
        insurance=money["insurance"],
        other_charges=money["other_charges"],
        total=money["total"],
        citations={
            "invoice_number": cite(invoice_page),
            "issue_date": cite(date_page),
            "incoterm": cite(incoterm_page),
            "currency": cite(currency_page),
            "seller.name": cite(seller_page),
            "buyer.name": cite(buyer_page),
            **{field: cite(money_pages[field]) for field in _TOTALS},
        },
    )
