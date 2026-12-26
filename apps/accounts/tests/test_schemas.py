"""Tests for explicit, nullable workspace pricing configuration."""

from decimal import Decimal

import pytest
from pydantic import ValidationError

from apps.accounts.schemas import WorkspacePlanConfig


def test_workspace_pricing_defaults_to_unconfigured():
    pricing = WorkspacePlanConfig()

    assert pricing.monthly_base_fee is None
    assert pricing.per_shipment_fee is None
    assert pricing.currency is None


def test_workspace_pricing_uses_decimal_and_requires_currency_when_set():
    pricing = WorkspacePlanConfig(
        currency="KES",
        monthly_base_fee="1250.00",
        per_shipment_fee="40.00",
        included_shipments=50,
    )

    assert pricing.monthly_base_fee == Decimal("1250.00")
    assert pricing.per_shipment_fee == Decimal("40.00")

    with pytest.raises(ValidationError, match="currency is required"):
        WorkspacePlanConfig(monthly_base_fee="1250.00")


def test_workspace_pricing_rejects_unknown_configuration_fields():
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        WorkspacePlanConfig(exchange_rate="129.00")
