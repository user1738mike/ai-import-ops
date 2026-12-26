"""Page-attributed text sources for document extraction."""

from __future__ import annotations

from pathlib import Path

from pypdf import PdfReader

from apps.documents.extractors.errors import ExtractionError


class PdfTextSource:
    """Reads a PDF and yields its page texts, 1-based page numbers."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    def pages(self) -> list[str]:
        try:
            reader = PdfReader(str(self.path))
        except Exception as exc:  # unreadable or not a PDF
            raise ExtractionError(f"cannot read PDF {self.path}: {exc}") from exc
        texts: list[str] = []
        for index, page in enumerate(reader.pages, start=1):
            try:
                texts.append(page.extract_text() or "")
            except Exception as exc:
                raise ExtractionError(
                    f"cannot extract text from page {index} of {self.path}: {exc}"
                ) from exc
        if not texts:
            raise ExtractionError(f"PDF {self.path} has no pages")
        return texts
