"""The nine canonical document types must match across every layer.

These tests are the guard against the drift that let the upload API, the
frontend selector, and the rule engine disagree about the document vocabulary.
"""

import pytest

from apps.compliance.rules.acd_v1 import ACD_V1_RULE_SET
from apps.compliance.rules.base import DOCUMENT_FIELD_MAP, DOCUMENT_KEY_ALIASES
from apps.documents.extractors.schema import (
    DOCUMENT_SCHEMAS,
    validate_rule_schema_alignment,
)
from apps.documents.models import (
    EXTRACTABLE_DOCUMENT_TYPE_CHOICES,
    DocumentType,
)
from apps.documents.serializers import DocumentUploadSerializer
from apps.documents.taxonomy import (
    CANONICAL_DOCUMENT_TYPES,
    TRANSPORT_DOCUMENT_FAMILY,
    canonical_document_type,
    document_type_label,
    family_is_satisfied,
    resolve_required_documents,
    transport_document_for_mode,
)

EXPECTED_TYPES = (
    "commercial_invoice",
    "packing_list",
    "bill_of_lading",
    "airway_bill",
    "export_declaration",
    "certificate_of_origin",
    "insurance_certificate",
    "idf_permit",
    "freight_invoice",
)


class TestCanonicalTaxonomy:
    def test_taxonomy_is_the_agreed_nine_types_in_order(self):
        assert CANONICAL_DOCUMENT_TYPES == EXPECTED_TYPES

    def test_model_choices_match_the_taxonomy(self):
        assert tuple(value for value, _label in DocumentType.choices) == CANONICAL_DOCUMENT_TYPES

    def test_upload_choices_match_the_taxonomy(self):
        assert tuple(value for value, _label in EXTRACTABLE_DOCUMENT_TYPE_CHOICES) == (
            CANONICAL_DOCUMENT_TYPES
        )

    def test_upload_serializer_accepts_every_canonical_type(self):
        field = DocumentUploadSerializer().fields["document_type"]
        assert set(field.choices) == set(CANONICAL_DOCUMENT_TYPES)

    def test_extraction_schemas_match_the_taxonomy(self):
        assert tuple(DOCUMENT_SCHEMAS) == CANONICAL_DOCUMENT_TYPES

    def test_rule_field_map_matches_the_taxonomy(self):
        assert tuple(DOCUMENT_FIELD_MAP) == CANONICAL_DOCUMENT_TYPES

    def test_every_rule_is_backed_by_a_document_schema(self):
        assert validate_rule_schema_alignment(ACD_V1_RULE_SET.rules) == ()

    def test_labels_are_defined_for_every_type(self):
        for document_type in CANONICAL_DOCUMENT_TYPES:
            assert document_type_label(document_type)
            assert document_type_label(document_type) != document_type


class TestAliases:
    def test_legacy_spellings_resolve_to_one_canonical_type(self):
        assert canonical_document_type("invoice") == "commercial_invoice"
        assert canonical_document_type("draft_bl") == "bill_of_lading"
        assert canonical_document_type("awb") == "airway_bill"

    def test_packing_list_is_never_an_export_declaration(self):
        assert canonical_document_type("packing_list") == "packing_list"
        assert canonical_document_type("export_declaration") == "export_declaration"
        assert "packing_list" not in DOCUMENT_KEY_ALIASES
        assert DOCUMENT_KEY_ALIASES.get("packing_list") is None

    def test_draft_bl_is_no_longer_a_stored_document_type(self):
        assert "draft_bl" not in CANONICAL_DOCUMENT_TYPES
        assert "draft_bl" not in {value for value, _label in DocumentType.choices}

    def test_unknown_types_are_rejected(self):
        with pytest.raises(ValueError, match="unknown document type"):
            canonical_document_type("packing_slip")


class TestTransportFamily:
    def test_bill_of_lading_and_airway_bill_fill_the_same_slot(self):
        assert TRANSPORT_DOCUMENT_FAMILY == {"bill_of_lading", "airway_bill"}
        assert family_is_satisfied("bill_of_lading", {"airway_bill"})
        assert family_is_satisfied("airway_bill", {"bill_of_lading"})
        assert not family_is_satisfied("bill_of_lading", {"commercial_invoice"})

    def test_mode_selects_the_expected_transport_document(self):
        assert transport_document_for_mode("sea") == "bill_of_lading"
        assert transport_document_for_mode("air") == "airway_bill"
        assert transport_document_for_mode("road") is None

    def test_required_documents_collapse_to_what_is_uploaded(self):
        required = ["commercial_invoice", "packing_list", "bill_of_lading", "airway_bill"]
        assert resolve_required_documents(required, {"bill_of_lading"}, "sea") == [
            "commercial_invoice",
            "packing_list",
            "bill_of_lading",
        ]
        assert resolve_required_documents(required, {"airway_bill"}, "air") == [
            "commercial_invoice",
            "packing_list",
            "airway_bill",
        ]

    def test_required_documents_fall_back_to_the_mode_default(self):
        required = ["commercial_invoice", "airway_bill", "bill_of_lading"]
        assert resolve_required_documents(required, set(), "air") == [
            "commercial_invoice",
            "airway_bill",
        ]
        assert resolve_required_documents(required, set(), "sea") == [
            "commercial_invoice",
            "bill_of_lading",
        ]
