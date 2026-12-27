"""HTTP serializers for tariff search and landed-cost valuations."""

from __future__ import annotations

from decimal import Decimal

from rest_framework import serializers

from apps.landed_cost.calculators.cet_rates import EAC_CET_DUTY_BANDS
from apps.landed_cost.models import ClearingChargeLine, LandedCostValuation, ValuationLine


class ValuationLineInputSerializer(serializers.Serializer):
    """One invoice line. Rates are optional only where the CET config knows them."""

    description = serializers.CharField(max_length=255, trim_whitespace=True)
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    unit = serializers.CharField(max_length=16, required=False, allow_blank=True, default="")
    unit_price = serializers.DecimalField(max_digits=16, decimal_places=4, min_value=Decimal("0"))
    hs_code = serializers.RegexField(r"^\d{6,10}$")
    duty_rate = serializers.DecimalField(
        max_digits=5,
        decimal_places=4,
        required=False,
        allow_null=True,
        min_value=Decimal("0"),
        max_value=Decimal("1"),
    )
    excise_rate = serializers.DecimalField(
        max_digits=5,
        decimal_places=4,
        required=False,
        allow_null=True,
        min_value=Decimal("0"),
        max_value=Decimal("1"),
    )
    non_excisable = serializers.BooleanField(required=False, default=False)


class ClearingChargeInputSerializer(serializers.Serializer):
    """A user-entered clearing charge; the engine never invents one."""

    description = serializers.CharField(max_length=255, trim_whitespace=True)
    currency = serializers.RegexField(r"^[A-Za-z]{3}$")
    amount = serializers.DecimalField(max_digits=18, decimal_places=2, min_value=Decimal("0"))


class ValuationInputSerializer(serializers.Serializer):
    """Everything a valuation needs, with no defaulted exchange rate."""

    currency = serializers.RegexField(r"^[A-Za-z]{3}$")
    incoterm = serializers.CharField(
        max_length=3,
        required=False,
        allow_blank=True,
        default="",
    )
    freight = serializers.DecimalField(
        max_digits=18,
        decimal_places=2,
        required=False,
        default=Decimal("0"),
        min_value=Decimal("0"),
    )
    insurance = serializers.DecimalField(
        max_digits=18,
        decimal_places=2,
        required=False,
        default=Decimal("0"),
        min_value=Decimal("0"),
    )
    exchange_rate = serializers.DecimalField(
        max_digits=18,
        decimal_places=6,
        required=False,
        allow_null=True,
        min_value=Decimal("0.000001"),
    )
    rate_source = serializers.CharField(
        max_length=120,
        required=False,
        allow_blank=True,
        default="",
    )
    rate_date = serializers.DateField(required=False, allow_null=True)
    lines = ValuationLineInputSerializer(many=True, allow_empty=False)
    clearing_charges = ClearingChargeInputSerializer(
        many=True,
        required=False,
        default=list,
    )


class ValuationLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ValuationLine
        fields = (
            "line_number",
            "description",
            "quantity",
            "unit",
            "unit_price",
            "hs_code",
            "hs_description",
            "duty_rate",
            "excise_rate",
            "line_fob",
            "cif_share",
            "import_duty",
            "excise",
            "taxes_total",
        )
        read_only_fields = fields


class ClearingChargeSerializer(serializers.ModelSerializer):
    class Meta:
        model = ClearingChargeLine
        fields = ("description", "currency", "amount")
        read_only_fields = fields


class LandedCostValuationSerializer(serializers.ModelSerializer):
    """The persisted valuation, its lines, and the frozen totals snapshot."""

    lines = ValuationLineSerializer(many=True, read_only=True)
    clearing_charges = ClearingChargeSerializer(many=True, read_only=True)
    fx_required = serializers.SerializerMethodField()
    cet_duty_bands = serializers.SerializerMethodField()

    class Meta:
        model = LandedCostValuation
        fields = (
            "id",
            "shipment",
            "converted_shipment",
            "currency",
            "incoterm",
            "freight",
            "insurance",
            "exchange_rate",
            "rate_source",
            "rate_date",
            "totals",
            "calculated_at",
            "created_at",
            "fx_required",
            "cet_duty_bands",
            "lines",
            "clearing_charges",
        )
        read_only_fields = fields

    def get_fx_required(self, valuation: LandedCostValuation) -> bool:
        return valuation.exchange_rate is None

    def get_cet_duty_bands(self, valuation: LandedCostValuation) -> list[str]:
        return [f"{band * 100:.0f}" for band in EAC_CET_DUTY_BANDS]


class TariffResultSerializer(serializers.Serializer):
    hs_code = serializers.CharField()
    description = serializers.CharField()
    section = serializers.CharField()
    duty_rate = serializers.CharField(allow_null=True)
    duty_rate_configured = serializers.BooleanField()
    excise_rate = serializers.CharField(allow_null=True)


class ConvertQuoteInputSerializer(serializers.Serializer):
    """Create a real shipment from a saved quote."""

    quote_id = serializers.IntegerField(min_value=1)
    importer_name = serializers.CharField(max_length=255, trim_whitespace=True)
    transport_mode = serializers.ChoiceField(
        choices=("sea", "air", "road", "rail"),
        required=False,
        allow_blank=True,
        default="",
    )
    importer_client = serializers.IntegerField(required=False, allow_null=True)
