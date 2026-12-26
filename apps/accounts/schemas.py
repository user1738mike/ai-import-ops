"""Typed workspace configuration schemas."""

from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class WorkspacePlanConfig(BaseModel):
    """Optional pricing values; absent values remain explicitly unconfigured."""

    model_config = ConfigDict(extra="forbid")

    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    monthly_base_fee: Decimal | None = Field(default=None, ge=0)
    per_shipment_fee: Decimal | None = Field(default=None, ge=0)
    included_shipments: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _priced_plans_require_currency(self) -> "WorkspacePlanConfig":
        if (
            self.currency is None
            and (self.monthly_base_fee is not None or self.per_shipment_fee is not None)
        ):
            raise ValueError("currency is required when pricing is configured")
        return self
