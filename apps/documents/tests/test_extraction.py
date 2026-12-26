"""Tests for the deterministic PDF/document extraction adapter."""

from decimal import Decimal

import pytest
from pydantic import ValidationError

from apps.documents.extractors.errors import ExtractionError
from apps.documents.extractors.invoice_adapter import parse_invoice
from apps.documents.extractors.packing_adapter import parse_packing_list
from apps.documents.extractors.pdf_source import PdfTextSource


def _pdf_bytes(page_texts: list[list[str]]) -> bytes:
    """Build a minimal valid single-font PDF whose pages carry plain text."""

    def escape(value: str) -> str:
        return value.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")

    objects: list[bytes] = []
    n_pages = len(page_texts)

    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{5 + 2 * i} 0 R" for i in range(n_pages))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {n_pages} >>".encode())
    objects.append(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica " b"/Encoding /WinAnsiEncoding >>"
    )
    for i, lines in enumerate(page_texts):
        stream = (
            "BT /F1 10 Tf 40 700 Td 14 TL\n"
            + "".join(f"({escape(line)}) Tj T*\n" for line in lines)
            + "ET"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream".encode())
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> "
                f"/MediaBox [0 0 612 792] /Contents {4 + 2 * i} 0 R >>"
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


INVOICE_PAGE_ONE = [
    "Invoice Number: INV-2026-001",
    "Invoice Date: 2026-08-01",
    "Incoterm: FOB",
    "Currency: USD",
    "Seller: Acme Traders Ltd",
    "Buyer: Nairobi Retail Ltd",
    "L1|Solar charge controller|HS 8537100090|10 PCS x 2.5000 = 25.00",
]
INVOICE_PAGE_TWO = [
    "Subtotal: 25.00",
    "Freight: 5.00",
    "Insurance: 1.00",
    "Other charges: 0.00",
    "Total: 31.00",
]
PACKING_PAGE_ONE = [
    "Packing List Number: PL-2026-001",
    "Invoices: INV-2026-001",
    "P|2|100.000|110.000",
]
PACKING_PAGE_TWO = [
    "Packages: 2",
    "Net weight: 100.000",
    "Gross weight: 110.000",
]


def _invoice_pages(extra_page_one=None):
    page_one = list(INVOICE_PAGE_ONE)
    if extra_page_one:
        page_one = page_one + extra_page_one
    return ["\n".join(page_one), "\n".join(INVOICE_PAGE_TWO)]


def _packing_pages():
    return ["\n".join(PACKING_PAGE_ONE), "\n".join(PACKING_PAGE_TWO)]


class TestInvoiceAdapter:
    def test_parses_valid_invoice_with_page_citations(self):
        invoice = parse_invoice(_invoice_pages(), "doc-inv-1")
        assert invoice.invoice_number == "INV-2026-001"
        assert invoice.incoterm == "FOB"
        assert invoice.currency == "USD"
        assert invoice.seller.name == "Acme Traders Ltd"
        assert invoice.total == Decimal("31.00")
        assert invoice.lines[0].hs_code == "8537100090"
        assert invoice.lines[0].quantity == Decimal("10")

    def test_citations_point_at_source_pages(self):
        invoice = parse_invoice(_invoice_pages(), "doc-inv-1")
        assert invoice.citation_for("invoice_number").page == 1
        assert invoice.citation_for("total").page == 2
        assert invoice.citation_for("total").document_id == "doc-inv-1"
        assert invoice.citation_for("total").confidence == Decimal("1")
        assert invoice.lines[0].citation_for("hs_code").page == 1
        assert invoice.lines[0].citation_for("line_total").page == 1

    def test_missing_field_raises_extraction_error(self):
        pages = ["\n".join(INVOICE_PAGE_ONE[1:]), "\n".join(INVOICE_PAGE_TWO)]
        with pytest.raises(ExtractionError, match="invoice_number"):
            parse_invoice(pages, "doc-inv-2")

    def test_missing_totals_raise_extraction_error(self):
        pages = ["\n".join(INVOICE_PAGE_ONE), "\n".join(INVOICE_PAGE_TWO[:-1])]
        with pytest.raises(ExtractionError, match="total"):
            parse_invoice(pages, "doc-inv-3")

    def test_schema_rejects_unreconciled_extracted_totals(self):
        totals = list(INVOICE_PAGE_TWO)
        totals[-1] = "Total: 30.00"
        pages = ["\n".join(INVOICE_PAGE_ONE), "\n".join(totals)]
        with pytest.raises(ValidationError):
            parse_invoice(pages, "doc-inv-4")

    def test_line_precision_violation_surfaces_as_validation_error(self):
        page_one = list(INVOICE_PAGE_ONE)
        page_one[-1] = "L1|Solar charge controller|HS 8537100090|10.12345 PCS x 2.5000 = 25.00"
        pages = ["\n".join(page_one), "\n".join(INVOICE_PAGE_TWO)]
        with pytest.raises(ValidationError):
            parse_invoice(pages, "doc-inv-5")


class TestPackingAdapter:
    def test_parses_valid_packing_list_with_page_citations(self):
        packing = parse_packing_list(_packing_pages(), "doc-pl-1")
        assert packing.packing_list_number == "PL-2026-001"
        assert packing.referenced_invoice_numbers == ["INV-2026-001"]
        assert packing.total_packages == 2
        assert packing.total_gross_weight == Decimal("110.000")
        assert packing.items[0].net_weight == Decimal("100.000")

    def test_citations_point_at_source_pages(self):
        packing = parse_packing_list(_packing_pages(), "doc-pl-1")
        assert packing.citation_for("packing_list_number").page == 1
        assert packing.citation_for("total_gross_weight").page == 2
        assert packing.items[0].citation_for("net_weight").page == 1

    def test_totals_mismatch_surfaces_as_validation_error(self):
        page_two = list(PACKING_PAGE_TWO)
        page_two[0] = "Packages: 3"
        pages = ["\n".join(PACKING_PAGE_ONE), "\n".join(page_two)]
        with pytest.raises(ValidationError):
            parse_packing_list(pages, "doc-pl-2")

    def test_missing_number_raises_extraction_error(self):
        pages = ["\n".join(PACKING_PAGE_ONE[1:]), "\n".join(PACKING_PAGE_TWO)]
        with pytest.raises(ExtractionError, match="packing_list_number"):
            parse_packing_list(pages, "doc-pl-3")


class TestPdfTextSource:
    def test_reads_pages_from_generated_pdf(self, tmp_path):
        pdf = tmp_path / "invoice.pdf"
        pdf.write_bytes(_pdf_bytes([INVOICE_PAGE_ONE, INVOICE_PAGE_TWO]))
        source = PdfTextSource(pdf)
        pages = source.pages()
        assert len(pages) == 2
        assert "Invoice Number: INV-2026-001" in pages[0]
        assert "Total: 31.00" in pages[1]

    def test_invoice_pipeline_from_pdf_bytes(self, tmp_path):
        pdf = tmp_path / "invoice.pdf"
        pdf.write_bytes(_pdf_bytes([INVOICE_PAGE_ONE, INVOICE_PAGE_TWO]))
        invoice = parse_invoice(PdfTextSource(pdf).pages(), "doc-inv-pdf")
        assert invoice.invoice_number == "INV-2026-001"
        assert invoice.citation_for("total").page == 2

    def test_unreadable_file_raises_extraction_error(self, tmp_path):
        bad = tmp_path / "bad.pdf"
        bad.write_bytes(b"not a pdf")
        with pytest.raises(ExtractionError, match="cannot read PDF"):
            PdfTextSource(bad).pages()

    def test_packing_pipeline_from_pdf_bytes(self, tmp_path):
        pdf = tmp_path / "packing.pdf"
        pdf.write_bytes(_pdf_bytes([PACKING_PAGE_ONE, PACKING_PAGE_TWO]))
        packing = parse_packing_list(PdfTextSource(pdf).pages(), "doc-pl-pdf")
        assert packing.total_packages == 2
        assert packing.citation_for("total_net_weight").page == 2
