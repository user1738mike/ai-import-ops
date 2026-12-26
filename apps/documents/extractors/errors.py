"""Extraction-layer errors."""

from __future__ import annotations


class ExtractionError(ValueError):
    """Raised when a document cannot be parsed into a domain schema."""
