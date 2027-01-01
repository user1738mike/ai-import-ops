"""Discrepancy identity, listing, and audited resolution.

A finding is addressed by a stable ``finding_key``; resolving it appends an
audited decision and stops the finding from blocking readiness, while the
immutable ``CheckRun`` keeps reporting that the documents still disagree.
"""

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.compliance.discrepancies import finding_key, is_resolvable, iter_findings
from apps.compliance.models import DiscrepancyResolution
from apps.documents.tests.support import build_bundle
from apps.shipments.models import CheckRun, Shipment


@pytest.fixture
def reviewer(db):
    return get_user_model().objects.create_user(
        username="discrepancy-reviewer",
        password="test-password",
    )


@pytest.fixture
def client_for(reviewer):
    client = APIClient()
    client.force_authenticate(user=reviewer)
    return client


@pytest.fixture(autouse=True)
def disable_llm_by_default(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


def _shipment(user, reference="SHP-DISC-001", **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        created_by=user,
        **kwargs,
    )


def _checked_shipment(client, user, overrides=None, **kwargs):
    """A shipment whose latest check has exactly the findings the test built."""
    shipment = _shipment(user, **kwargs)
    build_bundle(shipment, overrides)
    response = client.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert response.status_code == 201, response.data
    return shipment


def _discrepancies(client, shipment):
    response = client.get(reverse("shipment-discrepancies", kwargs={"shipment_id": shipment.pk}))
    assert response.status_code == 200, response.data
    return response.data


def _resolve(client, shipment, key, **payload):
    return client.post(
        reverse(
            "shipment-discrepancy-resolve",
            kwargs={"shipment_id": shipment.pk, "finding_key": key},
        ),
        payload,
        format="json",
    )


def test_finding_key_is_order_insensitive_and_code_specific():
    left = finding_key("mismatch", "value", ["commercial_invoice", "export_declaration"])
    reordered = finding_key("mismatch", "value", ["export_declaration", "commercial_invoice"])
    assert left == reordered
    assert len(left) == 40
    assert finding_key("mismatch", "weight", ["commercial_invoice"]) != finding_key(
        "missing_weight_unit", "weight", ["commercial_invoice"]
    )
    assert finding_key("mismatch", "value", ["a", "b"]) != finding_key(
        "mismatch", "value", ["a", "c"]
    )


def test_only_conflicts_are_resolvable():
    assert is_resolvable("mismatch")
    assert is_resolvable("missing_weight_unit")
    assert not is_resolvable("missing_document")
    assert not is_resolvable("missing_field")
    assert not is_resolvable(None)


def test_iter_findings_is_empty_without_a_result():
    assert iter_findings(None) == []
    assert iter_findings({}) == []


@pytest.mark.django_db
def test_value_mismatch_is_listed_with_a_stable_key(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    payload = _discrepancies(client_for, shipment)

    assert payload["unresolved_count"] == 1
    finding = payload["discrepancies"][0]
    assert finding["code"] == "mismatch"
    assert finding["field_name"] == "value"
    assert finding["documents"] == ["commercial_invoice", "export_declaration"]
    assert finding["resolvable"] is True
    assert finding["unresolved"] is True
    assert finding["resolution"] is None
    assert finding["finding_key"] == finding_key(
        "mismatch", "value", ["commercial_invoice", "export_declaration"]
    )
    assert "101.00" in finding["message"]


@pytest.mark.django_db
def test_accepting_a_source_records_who_when_and_which_document(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    key = _discrepancies(client_for, shipment)["discrepancies"][0]["finding_key"]

    response = _resolve(client_for, shipment, key, resolution_action="accept_source_a")
    assert response.status_code == 201, response.data

    resolution = response.data["resolution"]
    assert resolution["resolution_action"] == "accept_source_a"
    assert resolution["accepted_document"] == "commercial_invoice"
    assert resolution["field_name"] == "value"
    assert resolution["finding_code"] == "mismatch"
    assert resolution["resolved_by"] == reviewer.pk
    assert resolution["resolved_by_username"] == "discrepancy-reviewer"
    assert resolution["resolved_at"]
    assert resolution["reason"] == ""

    # The decision settles readiness without rewriting the documents.
    assert response.data["status"]["ready_for_lodgement"] is True
    assert response.data["status"]["unresolved_discrepancy_count"] == 0
    assert response.data["check_run"]["passed"] is False

    assert DiscrepancyResolution.objects.filter(shipment=shipment).count() == 1
    after = _discrepancies(client_for, shipment)
    assert after["unresolved_count"] == 0
    assert after["discrepancies"][0]["resolution"]["accepted_document"] == "commercial_invoice"


@pytest.mark.django_db
def test_source_b_accepts_the_other_document(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    key = _discrepancies(client_for, shipment)["discrepancies"][0]["finding_key"]

    response = _resolve(client_for, shipment, key, resolution_action="accept_source_b")
    assert response.status_code == 201, response.data
    assert response.data["resolution"]["accepted_document"] == "export_declaration"


@pytest.mark.django_db
def test_override_requires_an_audit_reason(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    key = _discrepancies(client_for, shipment)["discrepancies"][0]["finding_key"]

    refused = _resolve(client_for, shipment, key, resolution_action="override")
    assert refused.status_code == 400
    assert "reason" in refused.data
    assert DiscrepancyResolution.objects.count() == 0

    accepted = _resolve(
        client_for,
        shipment,
        key,
        resolution_action="override",
        reason="Declaration value corrected by the broker on 2026-12-20.",
    )
    assert accepted.status_code == 201, accepted.data
    assert accepted.data["resolution"]["reason"].startswith("Declaration value corrected")
    assert accepted.data["resolution"]["accepted_document"] == ""


@pytest.mark.django_db
def test_unitless_weight_conflict_is_resolvable_only_by_override(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"bill_of_lading": {"weight_unit": None}},
    )
    payload = _discrepancies(client_for, shipment)
    finding = next(
        item for item in payload["discrepancies"] if item["code"] == "missing_weight_unit"
    )
    assert finding["resolvable"] is True
    assert finding["documents"] == ["bill_of_lading"]

    refused = _resolve(
        client_for,
        shipment,
        finding["finding_key"],
        resolution_action="accept_source_a",
    )
    assert refused.status_code == 400
    assert "exactly two documents" in str(refused.data)

    accepted = _resolve(
        client_for,
        shipment,
        finding["finding_key"],
        resolution_action="override",
        reason="Only kilograms appear in the source paper.",
    )
    assert accepted.status_code == 201, accepted.data
    assert accepted.data["status"]["unresolved_discrepancy_count"] == 0
    assert accepted.data["status"]["ready_for_lodgement"] is True
    # The finding itself is still reported: a resolution is a decision, not data.
    assert accepted.data["check_run"]["passed"] is False
    still_reported = accepted.data["status"]["discrepancies"][0]
    assert still_reported["code"] == "missing_weight_unit"
    assert still_reported["unresolved"] is False


@pytest.mark.django_db
def test_missing_field_cannot_be_acknowledged_away(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"freight_invoice": {"currency": None}},
    )
    payload = _discrepancies(client_for, shipment)
    finding = next(item for item in payload["discrepancies"] if item["code"] == "missing_field")
    assert finding["resolvable"] is False

    response = _resolve(
        client_for,
        shipment,
        finding["finding_key"],
        resolution_action="override",
        reason="Will fix later.",
    )
    assert response.status_code == 400
    assert "finding_key" in response.data
    assert DiscrepancyResolution.objects.count() == 0


@pytest.mark.django_db
def test_missing_document_cannot_be_acknowledged_away(client_for, reviewer):
    shipment = _shipment(reviewer)
    build_bundle(shipment, {"freight_invoice": None})
    from apps.documents.models import Document

    Document.objects.filter(shipment=shipment, document_type="freight_invoice").delete()
    client_for.post(
        reverse("shipment-check", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )

    payload = _discrepancies(client_for, shipment)
    finding = next(item for item in payload["discrepancies"] if item["code"] == "missing_document")
    response = _resolve(
        client_for,
        shipment,
        finding["finding_key"],
        resolution_action="override",
        reason="Client says it is coming.",
    )
    assert response.status_code == 400
    assert DiscrepancyResolution.objects.count() == 0


@pytest.mark.django_db
def test_unknown_finding_key_is_not_found(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    response = _resolve(
        client_for,
        shipment,
        "0" * 40,
        resolution_action="override",
        reason="Nothing to override.",
    )
    assert response.status_code == 404


@pytest.mark.django_db
def test_resolution_requires_an_existing_check(client_for, reviewer):
    shipment = _shipment(reviewer)
    response = _resolve(
        client_for,
        shipment,
        "0" * 40,
        resolution_action="accept_source_a",
    )
    assert response.status_code == 404
    assert "Run a compliance check" in str(response.data)


@pytest.mark.django_db
def test_unknown_action_is_rejected(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    key = _discrepancies(client_for, shipment)["discrepancies"][0]["finding_key"]
    response = _resolve(client_for, shipment, key, resolution_action="dismiss")
    assert response.status_code == 400
    assert "resolution_action" in response.data


@pytest.mark.django_db
def test_resolutions_are_append_only_and_latest_wins(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    key = _discrepancies(client_for, shipment)["discrepancies"][0]["finding_key"]

    assert (
        _resolve(client_for, shipment, key, resolution_action="accept_source_a").status_code == 201
    )
    assert (
        _resolve(
            client_for,
            shipment,
            key,
            resolution_action="override",
            reason="Second look at the customs entry.",
        ).status_code
        == 201
    )

    assert DiscrepancyResolution.objects.filter(shipment=shipment).count() == 2
    latest = _discrepancies(client_for, shipment)["discrepancies"][0]["resolution"]
    assert latest["resolution_action"] == "override"


@pytest.mark.django_db
def test_resolution_survives_a_recheck(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    key = _discrepancies(client_for, shipment)["discrepancies"][0]["finding_key"]
    _resolve(client_for, shipment, key, resolution_action="accept_source_a")

    refreshed = client_for.post(
        reverse("shipment-compliance-status", kwargs={"shipment_id": shipment.pk}),
        {},
        format="json",
    )
    assert refreshed.status_code == 201, refreshed.data
    assert refreshed.data["unresolved_discrepancy_count"] == 0
    assert refreshed.data["ready_for_lodgement"] is True
    assert refreshed.data["discrepancies"][0]["finding_key"] == key


@pytest.mark.django_db
def test_compliance_status_reports_keys_for_every_finding(client_for, reviewer):
    shipment = _checked_shipment(
        client_for,
        reviewer,
        {"export_declaration": {"value": "101.00"}},
    )
    response = client_for.get(
        reverse("shipment-compliance-status", kwargs={"shipment_id": shipment.pk})
    )
    assert response.status_code == 200
    assert response.data["unresolved_discrepancy_count"] == 1
    assert response.data["ready_for_lodgement"] is False
    item = response.data["discrepancies"][0]
    assert set(item) >= {
        "finding_key",
        "code",
        "field_name",
        "documents",
        "message",
        "values",
        "resolvable",
        "unresolved",
        "resolution",
    }


@pytest.mark.django_db
def test_other_users_shipment_is_not_addressable(client_for, reviewer):
    owner = get_user_model().objects.create_user(username="other-owner", password="x")
    foreign_client = APIClient()
    foreign_client.force_authenticate(user=owner)
    shipment = _checked_shipment(
        foreign_client,
        owner,
        {"export_declaration": {"value": "101.00"}},
        reference="SHP-DISC-OTHER",
    )
    key = _discrepancies(foreign_client, shipment)["discrepancies"][0]["finding_key"]

    listing = client_for.get(reverse("shipment-discrepancies", kwargs={"shipment_id": shipment.pk}))
    assert listing.status_code == 404
    assert (
        _resolve(client_for, shipment, key, resolution_action="accept_source_a").status_code == 404
    )
    assert CheckRun.objects.filter(shipment=shipment).count() == 1
