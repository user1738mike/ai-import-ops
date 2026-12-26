"""End-to-end tests for account registration and first-shipment onboarding."""

from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from django.urls import reverse

from apps.accounts.models import UserProfile
from apps.documents.extractors.base import ExtractionResult, FieldExtraction
from apps.documents.models import Document, ExtractionRun
from apps.shipments.models import CheckRun, Shipment

FIXTURE_DIR = Path(__file__).parents[2] / "documents" / "tests" / "fixtures"
DOCUMENT_FIXTURES = (
    ("commercial_invoice", "commercial_invoice_good.pdf"),
    ("export_declaration", "export_declaration_good.pdf"),
    ("draft_bl", "draft_bl_good.pdf"),
    ("freight_invoice", "freight_invoice_good.pdf"),
)
PASSWORD = "Onboarding-Strong-Password-748!"


@pytest.fixture(autouse=True)
def disable_llm_by_default(settings):
    settings.AI_API_KEY = None
    settings.AI_MODEL = ""


@pytest.fixture
def importer(db):
    user = get_user_model().objects.create_user(
        username="pilot-importer",
        email="pilot@example.com",
        password=PASSWORD,
    )
    UserProfile.objects.create(
        user=user,
        company_name="Nairobi Retail Ltd",
        phone="+254700000000",
    )
    return user


@pytest.fixture
def logged_in_client(importer):
    client = Client()
    client.force_login(importer)
    return client


def _create_shipment(client, reference="SHP-ONBOARD-001"):
    return client.post(
        reverse("ui:onboarding_start"),
        {
            "reference": reference,
            "importer_name": "Nairobi Retail Ltd",
        },
    )


def _upload(client, shipment_id, document_type, filename):
    file_path = FIXTURE_DIR / filename
    return client.post(
        reverse("ui:onboarding_upload", kwargs={"shipment_id": shipment_id}),
        {
            "document_type": document_type,
            "file": SimpleUploadedFile(
                filename,
                file_path.read_bytes(),
                content_type="application/pdf",
            ),
        },
    )


@pytest.mark.django_db
def test_registration_creates_profile_logs_in_and_starts_onboarding():
    client = Client()
    response = client.post(
        reverse("accounts:register"),
        {
            "username": "new-importer",
            "email": "new@example.com",
            "company_name": "Coast Traders",
            "phone": "+254711111111",
            "password1": PASSWORD,
            "password2": PASSWORD,
        },
    )

    user = get_user_model().objects.get(username="new-importer")
    assert response.status_code == 302
    assert response.url == reverse("ui:onboarding_start")
    assert user.profile.company_name == "Coast Traders"
    assert user.profile.phone == "+254711111111"
    assert int(client.session["_auth_user_id"]) == user.pk


@pytest.mark.django_db
def test_login_and_post_logout_use_real_account_routes(importer):
    client = Client()
    login_response = client.post(
        reverse("accounts:login"),
        {"username": importer.username, "password": PASSWORD},
    )

    assert login_response.status_code == 302
    assert login_response.url == reverse("ui:shipment_list")
    assert client.get(reverse("ui:shipment_list")).status_code == 200

    logout_response = client.post(reverse("accounts:logout"))
    assert logout_response.status_code == 302
    assert client.get(reverse("ui:shipment_list")).status_code == 302


@pytest.mark.django_db
def test_empty_shipment_list_has_working_first_shipment_action(logged_in_client):
    response = logged_in_client.get(reverse("ui:shipment_list"))

    assert response.status_code == 200
    assert b"Your control tower is ready" in response.content
    assert reverse("ui:onboarding_start").encode() in response.content


@pytest.mark.django_db
def test_onboarding_start_prefills_company_and_assigns_shipment_owner(importer, logged_in_client):
    page = logged_in_client.get(reverse("ui:onboarding_start"))
    response = _create_shipment(logged_in_client)

    shipment = Shipment.objects.get(reference="SHP-ONBOARD-001")
    assert b'value="Nairobi Retail Ltd"' in page.content
    assert response.status_code == 302
    assert response.url == reverse(
        "ui:onboarding_upload",
        kwargs={"shipment_id": shipment.pk},
    )
    assert shipment.created_by == importer


@pytest.mark.django_db
def test_onboarding_upload_persists_document_and_extraction(
    logged_in_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    _create_shipment(logged_in_client)
    shipment = Shipment.objects.get(reference="SHP-ONBOARD-001")

    response = _upload(
        logged_in_client,
        shipment.pk,
        "commercial_invoice",
        "commercial_invoice_good.pdf",
    )

    document = Document.objects.get(shipment=shipment)
    extraction = ExtractionRun.objects.get(document=document)
    assert response.status_code == 302
    assert extraction.extractor_used == "fallback"
    assert extraction.fields["hs_code"]["value"] == "8471500000"
    assert extraction.fields["hs_code"]["source_snippet"]
    assert extraction.fields["hs_code"]["page_number"] >= 1
    assert document.file_hash


@pytest.mark.django_db
def test_scanned_upload_shows_manual_entry_status(
    logged_in_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    _create_shipment(logged_in_client)
    shipment = Shipment.objects.get(reference="SHP-ONBOARD-001")

    response = logged_in_client.post(
        reverse("ui:onboarding_upload", kwargs={"shipment_id": shipment.pk}),
        {
            "document_type": "commercial_invoice",
            "file": SimpleUploadedFile(
                "commercial_invoice_scanned.pdf",
                (FIXTURE_DIR / "commercial_invoice_scanned.pdf").read_bytes(),
                content_type="application/pdf",
            ),
        },
        follow=True,
    )

    assert response.status_code == 200
    assert b"manual entry required" in response.content
    assert ExtractionRun.objects.get(
        document__shipment=shipment
    ).extractor_used == "manual"


@pytest.mark.django_db
def test_first_check_redirects_to_source_evidence_detail(
    logged_in_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    _create_shipment(logged_in_client)
    shipment = Shipment.objects.get(reference="SHP-ONBOARD-001")
    for document_type, filename in DOCUMENT_FIXTURES:
        _upload(logged_in_client, shipment.pk, document_type, filename)

    response = logged_in_client.post(
        reverse("ui:onboarding_check", kwargs={"shipment_id": shipment.pk})
    )

    assert response.status_code == 302
    assert response.url == reverse("ui:shipment_detail", kwargs={"pk": shipment.pk})
    assert CheckRun.objects.filter(shipment=shipment).count() == 1
    detail = logged_in_client.get(response.url)
    assert detail.status_code == 200
    assert b"Confidence" in detail.content
    assert b"View source snippet" in detail.content
    assert b"page 1" in detail.content


@pytest.mark.django_db
def test_mismatch_shows_each_checked_value_with_its_own_snippet(
    logged_in_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    settings.AI_API_KEY = "test-key"
    _create_shipment(logged_in_client)
    shipment = Shipment.objects.get(reference="SHP-ONBOARD-001")

    def mock_extract(_extractor, document_key, _pages, document_id):
        value = (
            "8471500000"
            if document_key == "commercial_invoice"
            else "8471600000"
        )
        return ExtractionResult(
            document_key=document_key,
            document_id=document_id,
            fields={
                "hs_code": FieldExtraction(
                    value=value,
                    confidence=Decimal("0.95"),
                    page_number=1,
                    document_id=document_id,
                    source_snippet=f"{document_key} HS Code: {value}",
                )
            },
        )

    with patch(
        "apps.documents.extractors.llm_extractor.LlmExtractor.extract",
        autospec=True,
        side_effect=mock_extract,
    ):
        _upload(
            logged_in_client,
            shipment.pk,
            "commercial_invoice",
            "commercial_invoice_good.pdf",
        )
        _upload(
            logged_in_client,
            shipment.pk,
            "export_declaration",
            "export_declaration_good.pdf",
        )

    logged_in_client.post(
        reverse("ui:onboarding_check", kwargs={"shipment_id": shipment.pk})
    )
    detail = logged_in_client.get(
        reverse("ui:shipment_detail", kwargs={"pk": shipment.pk})
    )

    assert detail.status_code == 200
    assert b"8471500000" in detail.content
    assert b"8471600000" in detail.content
    assert b"commercial_invoice HS Code: 8471500000" in detail.content
    assert b"export_declaration HS Code: 8471600000" in detail.content


@pytest.mark.django_db
def test_check_with_skipped_document_reports_missing_upload(
    logged_in_client,
    settings,
    tmp_path,
):
    settings.MEDIA_ROOT = tmp_path
    _create_shipment(logged_in_client)
    shipment = Shipment.objects.get(reference="SHP-ONBOARD-001")
    for document_type, filename in DOCUMENT_FIXTURES:
        if document_type != "freight_invoice":
            _upload(logged_in_client, shipment.pk, document_type, filename)

    response = logged_in_client.post(
        reverse("ui:onboarding_check", kwargs={"shipment_id": shipment.pk})
    )
    detail = logged_in_client.get(response.url)

    check_run = CheckRun.objects.get(shipment=shipment)
    assert "freight_invoice" in check_run.result["missing_documents"]
    assert b"Missing documents" in detail.content
    assert b"upload Freight invoice" in detail.content


@pytest.mark.django_db
def test_user_cannot_view_another_importers_shipment(importer):
    shipment = Shipment.objects.create(
        reference="SHP-PRIVATE",
        importer_name="Nairobi Retail Ltd",
        created_by=importer,
    )
    other_user = get_user_model().objects.create_user(
        username="other-pilot",
        password=PASSWORD,
    )
    client = Client()
    client.force_login(other_user)

    listing = client.get(reverse("ui:shipment_list"))
    detail = client.get(reverse("ui:shipment_detail", kwargs={"pk": shipment.pk}))
    upload = client.get(
        reverse("ui:onboarding_upload", kwargs={"shipment_id": shipment.pk})
    )

    assert b"SHP-PRIVATE" not in listing.content
    assert detail.status_code == 404
    assert upload.status_code == 404
