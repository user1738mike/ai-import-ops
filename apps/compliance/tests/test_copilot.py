"""The reconciliation copilot: pattern evidence, internal checks, and the gate.

The copilot may only recommend a source when the workspace's own recorded
decisions support it and, even then, it must say which document looks weaker and
why. Everything here is asserted through the same service the endpoints call.
"""

from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.compliance.models import (
    DiscrepancyResolution,
    PatternFlag,
    PatternLibraryEntry,
    ResolutionAction,
)
from apps.compliance.services.copilot import (
    MIN_PATTERN_SAMPLES,
    PatternError,
    pattern_context,
    recommend_for_finding,
    record_pattern_flag,
)
from apps.compliance.services.resolution import NoRecommendation, resolve_discrepancy
from apps.documents.tests.support import build_bundle
from apps.shipments.models import Shipment


@pytest.fixture
def reviewer(db):
    return get_user_model().objects.create_user(username="copilot-clerk", password="x")


@pytest.fixture
def client_for(reviewer):
    client = APIClient()
    client.force_authenticate(user=reviewer)
    return client


@pytest.fixture(autouse=True)
def disable_llm(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _checked_shipment(client, user, overrides=None, reference="SHP-CO-PILOT-001"):
    """A shipment whose newest check holds a two-document value conflict."""
    shipment = Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        created_by=user,
    )
    build_bundle(shipment, overrides or {"export_declaration": {"value": "101.00"}})
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}), {}, format="json"
    )
    assert response.status_code == 201, response.data
    shipment.refresh_from_db()
    return shipment


def _value_finding(shipment):
    """The unresolved finding this test packet is built around."""
    from apps.compliance.discrepancies import iter_findings

    check_run = shipment.check_runs.order_by("-checked_at", "-pk").first()
    finding = next(
        item
        for item in iter_findings(check_run.result)
        if item["field_name"] == "value" and len(item["documents"]) == 2
    )
    return finding


def _pattern(shipment, finding, *, kept, overruled, samples, disagreements=0, **context):
    return PatternLibraryEntry.objects.create(
        importer_name=context.get("importer_name", shipment.importer_name),
        supplier_name=context.get("supplier_name", ""),
        hs_code=context.get("hs_code", ""),
        field_name=finding["field_name"],
        document_type=overruled,
        usually_correct_document_type=kept,
        sample_count=samples,
        disagreement_count=disagreements,
        confidence=PatternLibraryEntry.smoothed_confidence(samples, disagreements),
    )


def _recommendation(client, shipment, key):
    response = client.get(
        reverse(
            "shipment-discrepancy-recommendation",
            kwargs={"shipment_id": shipment.pk, "finding_key": key},
        )
    )
    assert response.status_code == 200, response.data
    return response.data


def test_smoothed_confidence_never_reaches_one_on_a_few_samples():
    assert PatternLibraryEntry.smoothed_confidence(0) == Decimal("0.0000")
    assert PatternLibraryEntry.smoothed_confidence(5) == Decimal("0.7143")
    assert PatternLibraryEntry.smoothed_confidence(10) == Decimal("0.8333")
    assert PatternLibraryEntry.smoothed_confidence(5, 5) == Decimal("0.4167")
    assert (
        PatternLibraryEntry.smoothed_confidence(5)
        < PatternLibraryEntry.smoothed_confidence(6)
        < PatternLibraryEntry.smoothed_confidence(20)
    )


@pytest.mark.django_db
def test_no_pattern_known_returns_null_with_zero_confidence(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer)
    finding = _value_finding(shipment)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["recommended_document_type"] is None
    assert payload["confidence"] == "0.00"
    assert payload["sample_count"] == 0
    assert payload["min_samples"] == MIN_PATTERN_SAMPLES
    assert any("No recorded decisions" in reason for reason in payload["reasons"])


@pytest.mark.django_db
def test_a_thin_pattern_falls_back_with_its_sample_count(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer)
    finding = _value_finding(shipment)
    documents = finding["documents"]
    _pattern(shipment, finding, kept=documents[0], overruled=documents[1], samples=3)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["recommended_document_type"] is None
    assert payload["confidence"] == "0.00"
    assert payload["sample_count"] == 3
    assert any(f"{MIN_PATTERN_SAMPLES} decisions" in reason for reason in payload["reasons"])


@pytest.mark.django_db
def test_enough_samples_recommend_the_document_the_workspace_kept(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer)
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_a, overruled=document_b, samples=6)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["recommended_document_type"] == document_a
    assert Decimal(payload["confidence"]) > Decimal("0.7")
    assert payload["sample_count"] == 6
    assert payload["pattern"]["usually_correct_document_type"] == document_a
    assert any("kept source" in reason for reason in payload["reasons"])
    assert payload["weaker_document"] is None


@pytest.mark.django_db
def test_the_pattern_reads_either_orientation_of_the_pair(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer)
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_b, overruled=document_a, samples=5)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["recommended_document_type"] == document_b


@pytest.mark.django_db
def test_a_pattern_for_another_importer_does_not_apply(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer)
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(
        shipment,
        finding,
        kept=document_a,
        overruled=document_b,
        samples=9,
        importer_name="Somebody Else Ltd",
    )

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["recommended_document_type"] is None
    assert payload["pattern"] is None


@pytest.mark.django_db
def test_internal_failures_make_the_weaker_document_visible_and_lower_confidence(
    client_for, reviewer
):
    # The invoice's own maths does not balance: 10 x 12.50 is not 100.00.
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {
            "commercial_invoice": {"unit_price": "12.50"},
            "export_declaration": {"value": "101.00"},
        },
    )
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    assert document_a == "commercial_invoice"
    _pattern(shipment, finding, kept=document_a, overruled=document_b, samples=10)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["weaker_document"] == "commercial_invoice"
    assert payload["recommended_document_type"] == document_a
    # 10 samples alone would be 0.83; recommending the document that fails its
    # own arithmetic costs it 0.20.
    assert Decimal(payload["confidence"]) < Decimal("0.83")
    assert any("Confidence is reduced" in reason for reason in payload["reasons"])
    assert payload["consistency"]["commercial_invoice"]["failed"] == 1


@pytest.mark.django_db
def test_a_clean_candidate_against_a_broken_one_earns_a_bonus(client_for, reviewer):
    # The export declaration's HS code is not a tariff line; the invoice is clean.
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {
            "export_declaration": {"value": "101.00", "hs_code": "8471"},
        },
    )
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_a, overruled=document_b, samples=10)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert payload["weaker_document"] == "export_declaration"
    assert Decimal(payload["confidence"]) > Decimal("0.83")
    assert any("fails none of its own internal checks" in reason for reason in payload["reasons"])


@pytest.mark.django_db
def test_flagging_records_the_disagreement_and_teaches_the_library(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_a, overruled=document_b, samples=6)

    response = client_for.post(
        reverse(
            "shipment-discrepancy-flag-pattern",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"correct_document_type": document_b, "note": "The invoice carries the old price."},
        format="json",
    )

    assert response.status_code == 201, response.data
    flag = response.data["flag"]
    assert flag["correct_document_type"] == document_b
    assert flag["recommended_document_type"] == document_a
    assert flag["agreed"] is False
    assert flag["note"] == "The invoice carries the old price."
    assert flag["flagged_by_username"] == "copilot-clerk"

    entry = response.data["pattern_entry"]
    assert entry["usually_correct_document_type"] == document_b
    assert entry["document_type"] == document_a
    assert entry["sample_count"] == 1
    assert PatternFlag.objects.filter(shipment=shipment).count() == 1

    # The row that made the copilot confident loses a little of it.
    trusted = PatternLibraryEntry.objects.get(
        document_type=document_b, usually_correct_document_type=document_a
    )
    assert trusted.disagreement_count == 1
    assert trusted.confidence < PatternLibraryEntry.smoothed_confidence(6)

    # And the same flag again raises this row's own sample count.
    client_for.post(
        reverse(
            "shipment-discrepancy-flag-pattern",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"correct_document_type": document_b},
        format="json",
    )
    assert PatternLibraryEntry.objects.get(pk=entry["id"]).sample_count == 2


@pytest.mark.django_db
def test_flagging_a_document_outside_the_conflict_is_refused(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)

    response = client_for.post(
        reverse(
            "shipment-discrepancy-flag-pattern",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"correct_document_type": "bill_of_lading"},
        format="json",
    )

    assert response.status_code == 400
    assert "correct_document_type" in response.data


@pytest.mark.django_db
def test_record_flag_requires_two_documents():
    shipment = Shipment.objects.create(
        reference="SHP-CO-PILOT-SINGLE", importer_name="Solo Ltd", created_by=None
    )
    finding = {"finding_key": "k", "field_name": "value", "documents": ["commercial_invoice"]}

    with pytest.raises(PatternError):
        record_pattern_flag(
            shipment, finding, correct_document_type="commercial_invoice", actor=None
        )


@pytest.mark.django_db
def test_context_uses_the_importer_supplier_and_hs_code(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)

    context = pattern_context(shipment, finding)

    assert context["importer_name"] == "Nairobi Retail Ltd"
    assert context["supplier_name"] == "Shenzhen Exports Ltd"
    assert context["hs_code"] == "8471500000"
    assert context["field_name"] == finding["field_name"]


@pytest.mark.django_db
def test_accepting_the_recommendation_is_its_own_audit_action(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_b, overruled=document_a, samples=8)

    response = client_for.post(
        reverse(
            "shipment-discrepancy-resolve",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"accept": "recommended"},
        format="json",
    )

    assert response.status_code == 201, response.data
    resolution = response.data["resolution"]
    assert resolution["resolution_action"] == ResolutionAction.ACCEPT_RECOMMENDED
    assert resolution["accepted_document"] == document_b
    assert "Copilot recommendation" in resolution["reason"]
    assert response.data["status"]["unresolved_discrepancy_count"] == 0


@pytest.mark.django_db
def test_accepting_a_recommendation_that_does_not_exist_is_a_400(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)

    response = client_for.post(
        reverse(
            "shipment-discrepancy-resolve",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"accept": "recommended"},
        format="json",
    )

    assert response.status_code == 400
    assert "accept" in response.data
    assert not DiscrepancyResolution.objects.filter(shipment=shipment).exists()


@pytest.mark.django_db
def test_the_accept_field_maps_onto_the_existing_actions(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)
    document_a, _document_b = finding["documents"]

    response = client_for.post(
        reverse(
            "shipment-discrepancy-resolve",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"accept": "doc_a"},
        format="json",
    )

    assert response.status_code == 201, response.data
    assert response.data["resolution"]["resolution_action"] == ResolutionAction.ACCEPT_SOURCE_A
    assert response.data["resolution"]["accepted_document"] == document_a


@pytest.mark.django_db
def test_sending_both_accept_and_resolution_action_is_refused(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)

    response = client_for.post(
        reverse(
            "shipment-discrepancy-resolve",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"accept": "doc_a", "resolution_action": "override", "reason": "both"},
        format="json",
    )

    assert response.status_code == 400
    assert "accept" in response.data


@pytest.mark.django_db
def test_service_level_recommendation_matches_the_endpoint(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_b, overruled=document_a, samples=5)

    service = recommend_for_finding(shipment, finding)
    endpoint = _recommendation(client_for, shipment, finding["finding_key"])

    assert service.recommended_document_type == endpoint["recommended_document_type"]
    assert format(service.confidence, "f") == endpoint["confidence"]


@pytest.mark.django_db
def test_resolving_a_recommendation_never_fabricates_one(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)

    with pytest.raises(NoRecommendation):
        resolve_discrepancy(
            shipment,
            finding["finding_key"],
            action=ResolutionAction.ACCEPT_RECOMMENDED,
            actor=reviewer,
        )


@pytest.mark.django_db
def test_a_repair_finding_has_no_recommendation_to_accept(client_for, reviewer):
    from apps.compliance.discrepancies import iter_findings

    shipment = _checked_shipment(client_for, reviewer, {"freight_invoice": None})
    check_run = shipment.check_runs.order_by("-checked_at", "-pk").first()
    finding = next(
        item for item in iter_findings(check_run.result) if item["code"] == "missing_document"
    )

    response = client_for.get(
        reverse(
            "shipment-discrepancy-recommendation",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        )
    )

    assert response.status_code == 400
    assert "repaired" in str(response.data["finding_key"])

    flag_response = client_for.post(
        reverse(
            "shipment-discrepancy-flag-pattern",
            kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
        ),
        {"correct_document_type": "freight_invoice"},
        format="json",
    )
    assert flag_response.status_code == 400


@pytest.mark.django_db
def test_an_unknown_finding_key_is_a_404(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})

    response = client_for.get(
        reverse(
            "shipment-discrepancy-recommendation",
            kwargs={"shipment_id": shipment.pk, "finding_key": "0" * 40},
        )
    )

    assert response.status_code == 404


@pytest.mark.django_db
def test_a_shipment_with_no_audit_has_nothing_to_recommend(client_for, reviewer):
    shipment = Shipment.objects.create(
        reference="SHP-CO-PILOT-NOAUDIT",
        importer_name="Nairobi Retail Ltd",
        created_by=reviewer,
    )

    response = client_for.get(
        reverse(
            "shipment-discrepancy-recommendation",
            kwargs={"shipment_id": shipment.pk, "finding_key": "0" * 40},
        )
    )

    assert response.status_code == 404
    assert "Run a compliance check" in response.data["detail"]


@pytest.mark.django_db
def test_the_copilot_is_tenant_scoped_and_requires_a_session(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)
    url = reverse(
        "shipment-discrepancy-recommendation",
        kwargs={"shipment_id": shipment.pk, "finding_key": finding["finding_key"]},
    )

    stranger = get_user_model().objects.create_user(username="copilot-stranger", password="x")
    other_client = APIClient()
    other_client.force_authenticate(user=stranger)
    assert other_client.get(url).status_code == 404
    assert APIClient().get(url).status_code == 403


@pytest.mark.django_db
def test_confidence_travels_as_a_string(client_for, reviewer):
    shipment = _checked_shipment(client_for, reviewer, {"export_declaration": {"value": "101.00"}})
    finding = _value_finding(shipment)
    document_a, document_b = finding["documents"]
    _pattern(shipment, finding, kept=document_a, overruled=document_b, samples=5)

    payload = _recommendation(client_for, shipment, finding["finding_key"])

    assert isinstance(payload["confidence"], str)
    assert payload["confidence"] == "0.71"
    assert payload["pattern"]["confidence"] == "0.71"
