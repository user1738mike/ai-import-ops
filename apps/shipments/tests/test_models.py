"""Persistence tests for Block 1 shipment fields and route defaults."""

from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model

from apps.shipments.models import ClearanceStage, Shipment


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("transport_mode", "port_of_discharge", "expected_free_days"),
    [
        ("sea", "KEMBA", 4),
        ("air", "KENBO", 2),
        ("sea", "USNYC", None),
        ("road", "KEMBA", None),
    ],
)
def test_shipment_free_day_defaults_are_route_specific(
    transport_mode,
    port_of_discharge,
    expected_free_days,
):
    user = get_user_model().objects.create_user(
        username=f"user-{transport_mode}-{port_of_discharge}",
    )

    shipment = Shipment.objects.create(
        reference=f"SHP-{transport_mode}-{port_of_discharge}",
        importer_name="Nairobi Retail",
        transport_mode=transport_mode,
        port_of_discharge=port_of_discharge,
        created_by=user,
    )

    assert shipment.free_days_allowed == expected_free_days
    assert shipment.daily_demurrage_rate is None
    assert shipment.clearance_stage == ClearanceStage.PACKET_RECEIVED


@pytest.mark.django_db
def test_shipment_preserves_explicit_free_days_and_decimal_demurrage():
    user = get_user_model().objects.create_user(username="explicit-rate")

    shipment = Shipment.objects.create(
        reference="SHP-EXPLICIT",
        importer_name="Nairobi Retail",
        transport_mode="sea",
        port_of_discharge="KEMBA",
        free_days_allowed=0,
        daily_demurrage_rate=Decimal("1500.00"),
        created_by=user,
    )

    assert shipment.free_days_allowed == 0
    assert shipment.daily_demurrage_rate == Decimal("1500.00")
