"""Behavioral tests for the live shipment dashboard and its controls."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.test import Client
from django.urls import reverse
from django.utils import timezone

from apps.accounts.models import UserProfile, Workspace, WorkspaceMembership
from apps.documents.models import (
    EXTRACTABLE_DOCUMENT_TYPE_CHOICES,
    Document,
    ExtractionRun,
)
from apps.shipments.models import CheckRun, ClearanceStage, Shipment


@pytest.fixture
def dashboard_client(db):
    user = get_user_model().objects.create_user(
        username="dashboard-operator",
        password="Dashboard-Password-480!",
    )
    client = Client()
    client.force_login(user)
    return client, user


def _shipment(user, reference, **values):
    importer_name = values.pop("importer_name", "Coast Traders")
    return Shipment.objects.create(
        reference=reference,
        importer_name=importer_name,
        created_by=user,
        **values,
    )


@pytest.mark.django_db
def test_control_tower_metrics_use_document_checks_and_exclude_delivered(dashboard_client):
    client, user = dashboard_client
    today = timezone.localdate()
    _shipment(user, "SHP-MISSING")

    mismatch = _shipment(user, "SHP-MISMATCH")
    CheckRun.objects.create(
        shipment=mismatch,
        rules_version="acd_v1",
        document_set_hash="a" * 64,
        passed=False,
        result={
            "missing_documents": [],
            "failures": [{"code": "mismatch", "field_name": "currency"}],
        },
    )
    _shipment(
        user,
        "SHP-DEMURRAGE",
        ata_date=today,
        free_days_allowed=1,
    )
    _shipment(
        user,
        "SHP-DELIVERED",
        clearance_stage=ClearanceStage.GATE_OUT,
    )

    response = client.get(reverse("ui:shipment_list"))

    assert response.status_code == 200
    assert response.context["summary"] == {
        "active": 3,
        "missing": 3,
        "mismatches": 1,
        "demurrage": 1,
        "exceptions": 3,
        "ready": 0,
    }
    assert b"SHP-DELIVERED" not in response.content
    assert b"Demurrage Risk" in response.content


@pytest.mark.django_db
def test_dashboard_search_finds_extracted_invoice_and_container_numbers(dashboard_client):
    client, user = dashboard_client
    for reference, field_name, value in (
        ("SHP-INVOICE-SEARCH", "invoice_number", "INV-SEARCH-318"),
        ("SHP-CONTAINER-SEARCH", "container_number", "CSQU3054383"),
    ):
        shipment = _shipment(user, reference)
        document = Document.objects.create(
            shipment=shipment,
            document_type="commercial_invoice",
            file="documents/search-fixture.pdf",
            original_filename="search-fixture.pdf",
            file_hash="b" * 64,
        )
        ExtractionRun.objects.create(
            document=document,
            extractor_used="fallback",
            fields={field_name: {"value": value}},
        )

    invoice_response = client.get(reverse("ui:shipment_list"), {"q": "INV-SEARCH-318"})
    container_response = client.get(
        reverse("ui:shipment_list"),
        {"q": "CSQU3054383"},
    )

    assert [item.reference for item in invoice_response.context["shipments"]] == [
        "SHP-INVOICE-SEARCH"
    ]
    assert [item.reference for item in container_response.context["shipments"]] == [
        "SHP-CONTAINER-SEARCH"
    ]


@pytest.mark.django_db
def test_filters_and_pagination_apply_to_real_shipment_rows(dashboard_client):
    client, user = dashboard_client
    for index in range(12):
        _shipment(
            user,
            f"SHP-PAGE-{index:02}",
            transport_mode="air" if index % 2 else "sea",
        )

    response = client.get(
        reverse("ui:shipment_list"),
        {"mode": "air", "page_size": "5"},
    )

    assert response.status_code == 200
    assert response.context["paginator"].count == 6
    assert len(response.context["shipments"]) == 5
    assert all(item.transport_mode == "air" for item in response.context["shipments"])
    assert b"Showing 1 to 5 of 6 entries" in response.content

    second_page = client.get(
        reverse("ui:shipment_list"),
        {"mode": "air", "page_size": "5", "page": "2"},
    )
    assert len(second_page.context["shipments"]) == 1


@pytest.mark.django_db
def test_csv_export_uses_active_user_scope_and_dashboard_filters(dashboard_client):
    client, user = dashboard_client
    _shipment(user, "SHP-EXPORT-KEEP", bill_or_awb_number="BL-KEEP")
    _shipment(user, "SHP-EXPORT-OMIT", bill_or_awb_number="BL-OMIT")
    _shipment(user, "SHP-EXPORT-INJECTION", importer_name="=SUM(1,1)")
    other_user = get_user_model().objects.create_user(username="other-dashboard-user")
    _shipment(other_user, "SHP-EXPORT-PRIVATE")

    response = client.get(
        reverse("ui:shipment_export"),
        {"q": "SHP-EXPORT-KEEP"},
    )
    contents = response.content.decode("utf-8")

    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/csv")
    assert "SHP-EXPORT-KEEP" in contents
    assert "SHP-EXPORT-OMIT" not in contents
    assert "SHP-EXPORT-PRIVATE" not in contents

    injected = client.get(
        reverse("ui:shipment_export"),
        {"q": "SHP-EXPORT-INJECTION"},
    )
    assert "'=SUM(1,1)" in injected.content.decode("utf-8")


@pytest.mark.django_db
def test_workspace_switcher_changes_the_tenant_scoped_shipment_list(dashboard_client):
    client, user = dashboard_client
    first = Workspace.objects.create(name="First workspace", created_by=user)
    second = Workspace.objects.create(name="Second workspace", created_by=user)
    for workspace in (first, second):
        WorkspaceMembership.objects.create(
            workspace=workspace,
            user=user,
            role=WorkspaceMembership.Role.OWNER,
        )
    UserProfile.objects.create(
        user=user,
        company_name="Broker",
        default_workspace=first,
    )
    _shipment(user, "SHP-FIRST-WORKSPACE", workspace=first)
    _shipment(user, "SHP-SECOND-WORKSPACE", workspace=second)

    first_response = client.get(reverse("ui:shipment_list"))
    switched = client.post(
        reverse("accounts:workspace_switch"),
        {"workspace_id": second.pk},
    )
    second_response = client.get(reverse("ui:shipment_list"))

    assert b"SHP-FIRST-WORKSPACE" in first_response.content
    assert b"SHP-SECOND-WORKSPACE" not in first_response.content
    assert b"active-workspace" in first_response.content
    assert switched.status_code == 302
    assert b"SHP-SECOND-WORKSPACE" in second_response.content
    assert b"SHP-FIRST-WORKSPACE" not in second_response.content


@pytest.mark.django_db
def test_workspace_switcher_rejects_nonmember_workspace(dashboard_client):
    client, user = dashboard_client
    outsider = get_user_model().objects.create_user(username="workspace-outsider")
    workspace = Workspace.objects.create(name="Private workspace", created_by=outsider)

    response = client.post(
        reverse("accounts:workspace_switch"),
        {"workspace_id": workspace.pk},
    )

    assert response.status_code == 404


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("payload", "expected_status"),
    [({}, 400), ({"workspace_id": "not-a-number"}, 404)],
)
def test_workspace_switcher_reports_invalid_selection(
    dashboard_client,
    payload,
    expected_status,
):
    client, _user = dashboard_client

    response = client.post(reverse("accounts:workspace_switch"), payload)

    assert response.status_code == expected_status


@pytest.mark.django_db
def test_demurrage_count_uses_explicit_ata_and_free_days_only(dashboard_client):
    client, user = dashboard_client
    today = timezone.localdate()
    risk = _shipment(
        user,
        "SHP-FREE-DAYS",
        ata_date=today - timedelta(days=1),
        free_days_allowed=2,
    )
    _shipment(user, "SHP-NO-ATA", free_days_allowed=0)

    response = client.get(reverse("ui:shipment_list"), {"triage": "demurrage"})

    assert response.status_code == 200
    assert response.context["summary"]["demurrage"] == 1
    assert [item.pk for item in response.context["shipments"]] == [risk.pk]
    assert risk.daily_demurrage_rate is None
    assert response.context["shipments"][0].free_days_remaining == 1


@pytest.mark.django_db
def test_empty_dashboard_links_to_real_packet_onboarding(dashboard_client):
    client, _user = dashboard_client

    response = client.get(reverse("ui:shipment_list"))

    assert response.status_code == 200
    assert b"Your control tower is ready" in response.content
    assert reverse("ui:onboarding_start").encode() in response.content


@pytest.mark.django_db
def test_readiness_requires_a_passed_check_and_all_supported_uploads(dashboard_client):
    client, user = dashboard_client
    shipment = _shipment(user, "SHP-READY-CHECK")
    for document_type, _label in EXTRACTABLE_DOCUMENT_TYPE_CHOICES:
        Document.objects.create(
            shipment=shipment,
            document_type=document_type,
            file=f"documents/{document_type}.pdf",
            original_filename=f"{document_type}.pdf",
            file_hash="c" * 64,
        )
    CheckRun.objects.create(
        shipment=shipment,
        rules_version="acd_v1",
        document_set_hash="d" * 64,
        passed=True,
        result={"missing_documents": [], "failures": []},
    )

    response = client.get(reverse("ui:shipment_list"), {"triage": "ready"})

    assert response.status_code == 200
    assert response.context["summary"]["ready"] == 1
    assert [item.reference for item in response.context["shipments"]] == [
        "SHP-READY-CHECK"
    ]
