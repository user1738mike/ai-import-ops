"""API tests for tariff search, shipment valuation, and the simulator."""

from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient

from apps.landed_cost.models import ClearingChargeLine, LandedCostValuation, ValuationLine
from apps.shipments.models import Shipment


@pytest.fixture
def broker(db):
    return get_user_model().objects.create_user(username="valuation-broker", password="x")


@pytest.fixture
def client_for(broker):
    client = APIClient()
    client.force_authenticate(user=broker)
    return client


def _shipment(user, reference="SHP-VAL-001", **kwargs):
    return Shipment.objects.create(
        reference=reference,
        importer_name="Nairobi Retail Ltd",
        created_by=user,
        **kwargs,
    )


def _payload(**overrides):
    data = {
        "currency": "USD",
        "incoterm": "FOB",
        "freight": "5.00",
        "insurance": "1.00",
        "lines": [
            {
                "description": "Solar charge controller",
                "quantity": "10",
                "unit": "PCS",
                "unit_price": "2.50",
                "hs_code": "8537100090",
                "non_excisable": True,
            }
        ],
    }
    data.update(overrides)
    return data


def _rated(**overrides):
    data = _payload(
        exchange_rate="129.500000",
        rate_source="CBK / KRA Customs",
        rate_date="2026-12-24",
    )
    data.update(overrides)
    return data


def _post_valuation(client, shipment, payload):
    return client.post(
        reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk}),
        payload,
        format="json",
    )


@pytest.mark.django_db
def test_tariff_search_serves_the_vendored_nomenclature(client_for):
    response = client_for.get(reverse("tariff-search"), {"q": "853710"})
    assert response.status_code == 200, response.data
    assert response.data["count"] >= 1
    top = response.data["results"][0]
    assert top["hs_code"] == "853710"
    assert top["duty_rate"] == "0.2500"
    assert top["duty_rate_configured"] is True
    assert response.data["cet_duty_bands"] == ["0", "10", "25", "35"]
    assert response.data["nomenclature"]["hs6_entries"] > 4000


@pytest.mark.django_db
def test_tariff_search_reports_unconfigured_lines_as_null(client_for):
    response = client_for.get(reverse("tariff-search"), {"q": "010121"})
    assert response.status_code == 200
    top = response.data["results"][0]
    assert top["hs_code"] == "010121"
    assert top["duty_rate"] is None
    assert top["duty_rate_configured"] is False


@pytest.mark.django_db
def test_tariff_search_requires_a_real_query(client_for):
    short = client_for.get(reverse("tariff-search"), {"q": "8"})
    assert short.status_code == 400
    assert "q" in short.data

    empty = client_for.get(reverse("tariff-search"), {"q": "no-such-goods-anywhere"})
    assert empty.status_code == 200
    assert empty.data["results"] == []


@pytest.mark.django_db
def test_valuation_requires_authentication(db):
    user = get_user_model().objects.create_user(username="anon-owner", password="x")
    shipment = _shipment(user)
    response = APIClient().post(
        reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk}),
        _payload(),
        format="json",
    )
    assert response.status_code in {401, 403}


@pytest.mark.django_db
def test_shipment_valuation_is_saved_with_its_lines(client_for, broker):
    shipment = _shipment(broker)
    response = _post_valuation(client_for, shipment, _payload())
    assert response.status_code == 201, response.data

    body = response.data
    assert body["shipment_id"] == shipment.pk
    assert body["fx_required"] is True
    valuation = body["valuation"]
    assert valuation["currency"] == "USD"
    assert Decimal(valuation["totals"]["cif"]) == Decimal("31.00")
    assert Decimal(valuation["totals"]["import_duty"]) == Decimal("7.75")
    assert valuation["totals"]["kes"] is None
    assert valuation["lines"][0]["hs_code"] == "853710"
    assert valuation["lines"][0]["duty_rate"] == "0.2500"
    assert valuation["lines"][0]["excise_rate"] == "0.0000"

    stored = LandedCostValuation.objects.get(shipment=shipment)
    assert stored.exchange_rate is None
    assert ValuationLine.objects.filter(valuation=stored).count() == 1


@pytest.mark.django_db
def test_valuation_with_a_rate_fills_the_kes_column(client_for, broker):
    shipment = _shipment(broker)
    response = _post_valuation(client_for, shipment, _rated())
    assert response.status_code == 201, response.data
    totals = response.data["valuation"]["totals"]
    assert totals["kes"]["cif"] == "4014.50"
    assert totals["kes"]["idf"] == "5000.00"
    assert totals["idf_floor_applied"] is True
    assert response.data["fx_required"] is False
    assert response.data["valuation"]["rate_source"] == "CBK / KRA Customs"


@pytest.mark.django_db
def test_recomputing_replaces_the_previous_valuation(client_for, broker):
    shipment = _shipment(broker)
    _post_valuation(client_for, shipment, _payload())
    stored = LandedCostValuation.objects.get(shipment=shipment)

    second = _post_valuation(
        client_for,
        shipment,
        _payload(
            clearing_charges=[{"description": "Agency fee", "currency": "USD", "amount": "120.00"}]
        ),
    )
    assert second.status_code == 201, second.data
    assert LandedCostValuation.objects.filter(shipment=shipment).count() == 1
    refreshed = LandedCostValuation.objects.get(shipment=shipment)
    assert refreshed.pk == stored.pk
    assert Decimal(refreshed.totals["clearing_total"]) == Decimal("120.00")
    assert ClearingChargeLine.objects.filter(valuation=refreshed).count() == 1


@pytest.mark.django_db
def test_get_returns_the_saved_valuation_or_null(client_for, broker):
    shipment = _shipment(broker)
    empty = client_for.get(reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk}))
    assert empty.status_code == 200
    assert empty.data["valuation"] is None
    assert empty.data["fx_required"] is True

    _post_valuation(client_for, shipment, _rated())
    filled = client_for.get(reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk}))
    assert filled.data["valuation"]["id"] == LandedCostValuation.objects.get(shipment=shipment).pk
    assert filled.data["fx_required"] is False


@pytest.mark.django_db
def test_valuation_refuses_an_unconfigured_duty_rate(client_for, broker):
    shipment = _shipment(broker)
    payload = _payload(
        lines=[
            {
                "description": "Live horses",
                "quantity": "1",
                "unit_price": "10.00",
                "hs_code": "010121",
                "non_excisable": True,
            }
        ]
    )
    response = _post_valuation(client_for, shipment, payload)
    assert response.status_code == 400
    assert "no configured CET duty rate" in str(response.data["detail"])
    assert LandedCostValuation.objects.count() == 0


@pytest.mark.django_db
def test_valuation_refuses_a_duty_rate_outside_the_bands(client_for, broker):
    shipment = _shipment(broker)
    payload = _payload(
        lines=[
            {
                "description": "Live horses",
                "quantity": "1",
                "unit_price": "10.00",
                "hs_code": "010121",
                "duty_rate": "0.15",
                "non_excisable": True,
            }
        ]
    )
    response = _post_valuation(client_for, shipment, payload)
    assert response.status_code == 400
    assert "not an EAC CET band" in str(response.data["detail"])


@pytest.mark.django_db
def test_valuation_refuses_silent_excise(client_for, broker):
    shipment = _shipment(broker)
    payload = _payload(
        lines=[
            {
                "description": "Solar charge controller",
                "quantity": "10",
                "unit_price": "2.50",
                "hs_code": "853710",
            }
        ]
    )
    response = _post_valuation(client_for, shipment, payload)
    assert response.status_code == 400
    assert "not configured as excisable" in str(response.data["detail"])


@pytest.mark.django_db
def test_valuation_refuses_a_bare_rate_without_provenance(client_for, broker):
    shipment = _shipment(broker)
    payload = _payload(exchange_rate="129.500000")
    response = _post_valuation(client_for, shipment, payload)
    assert response.status_code == 400
    assert "requires its source and date" in str(response.data["detail"])


@pytest.mark.django_db
def test_valuation_validates_the_payload_shape(client_for, broker):
    shipment = _shipment(broker)
    response = client_for.post(
        reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk}),
        {"currency": "US", "lines": []},
        format="json",
    )
    assert response.status_code == 400
    assert set(response.data) >= {"currency", "lines"}


@pytest.mark.django_db
def test_valuation_is_scoped_to_the_owner(client_for, broker):
    owner = get_user_model().objects.create_user(username="valuation-owner", password="x")
    owner_client = APIClient()
    owner_client.force_authenticate(user=owner)
    shipment = _shipment(owner, reference="SHP-VAL-OTHER")

    assert _post_valuation(client_for, shipment, _payload()).status_code == 404
    assert (
        client_for.get(
            reverse("shipment-landed-cost", kwargs={"shipment_id": shipment.pk})
        ).status_code
        == 404
    )
    assert LandedCostValuation.objects.count() == 0


@pytest.mark.django_db
def test_simulator_computes_and_keeps_the_quote(client_for, broker):
    response = client_for.post(reverse("simulator:simulator-landed-cost"), _rated(), format="json")
    assert response.status_code == 201, response.data
    valuation = response.data["valuation"]
    assert valuation["shipment"] is None
    assert valuation["totals"]["kes"]["idf"] == "5000.00"
    quote = LandedCostValuation.objects.get(pk=valuation["id"])
    assert quote.created_by == broker
    assert quote.shipment_id is None


@pytest.mark.django_db
def test_simulator_quote_converts_into_a_real_shipment(client_for, broker):
    quote = client_for.post(
        reverse("simulator:simulator-landed-cost"), _rated(), format="json"
    ).data["valuation"]

    response = client_for.post(
        reverse("simulator:simulator-convert-to-shipment"),
        {"quote_id": quote["id"], "importer_name": "Mombasa Traders Ltd", "transport_mode": "sea"},
        format="json",
    )
    assert response.status_code == 201, response.data

    shipment = Shipment.objects.get(pk=response.data["shipment_id"])
    assert shipment.importer_name == "Mombasa Traders Ltd"
    assert shipment.incoterm == "FOB"
    assert shipment.reference.startswith("SHP-")
    copied = LandedCostValuation.objects.get(shipment=shipment)
    assert copied.totals["kes"]["idf"] == "5000.00"
    assert copied.lines.count() == 1

    reused = client_for.post(
        reverse("simulator:simulator-convert-to-shipment"),
        {"quote_id": quote["id"], "importer_name": "Mombasa Traders Ltd"},
        format="json",
    )
    assert reused.status_code == 400
    assert "already been converted" in str(reused.data["quote_id"])


@pytest.mark.django_db
def test_simulator_cannot_convert_someone_elses_quote(client_for, broker):
    other = get_user_model().objects.create_user(username="other-quote-owner", password="x")
    other_client = APIClient()
    other_client.force_authenticate(user=other)
    foreign = other_client.post(
        reverse("simulator:simulator-landed-cost"), _payload(), format="json"
    ).data["valuation"]

    response = client_for.post(
        reverse("simulator:simulator-convert-to-shipment"),
        {"quote_id": foreign["id"], "importer_name": "Nairobi Retail Ltd"},
        format="json",
    )
    assert response.status_code == 404
    assert Shipment.objects.count() == 0


@pytest.mark.django_db
def test_converted_shipments_get_distinct_references(client_for, broker):
    first_quote = client_for.post(
        reverse("simulator:simulator-landed-cost"), _payload(), format="json"
    ).data["valuation"]
    second_quote = client_for.post(
        reverse("simulator:simulator-landed-cost"), _payload(), format="json"
    ).data["valuation"]

    references = []
    for quote in (first_quote, second_quote):
        response = client_for.post(
            reverse("simulator:simulator-convert-to-shipment"),
            {"quote_id": quote["id"], "importer_name": "Nairobi Retail Ltd"},
            format="json",
        )
        assert response.status_code == 201, response.data
        references.append(response.data["shipment_reference"])
    assert len(set(references)) == 2
