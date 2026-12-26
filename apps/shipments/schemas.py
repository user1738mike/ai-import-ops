"""Shipment and clearing-file schemas, plus the milestone state machine."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Any, Self

from pydantic import BaseModel, Field, field_validator, model_validator

from apps.documents.schemas import (
    INCOTERMS,
    Party,
    SourcedModel,
    normalize_incoterm,
)

__all__ = [
    "INCOTERMS",
    "ALLOWED_TRANSITIONS",
    "DEFAULT_FREE_DAYS_BY_ROUTE",
    "ClearanceStage",
    "MILESTONE_ORDER",
    "Milestone",
    "MilestoneEntry",
    "Shipment",
    "ShipmentFile",
    "TransportMode",
    "UNLOCODE_PATTERN",
    "validate_milestone_sequence",
]
# UN/LOCODE: two-letter country + three-character location code.
UNLOCODE_PATTERN = r"^[A-Z]{2}[A-Z0-9]{3}$"


class TransportMode(str, Enum):
    SEA = "sea"
    AIR = "air"
    ROAD = "road"
    RAIL = "rail"


DEFAULT_FREE_DAYS_BY_ROUTE: dict[tuple[TransportMode, str], int] = {
    (TransportMode.SEA, "KEMBA"): 4,
    (TransportMode.AIR, "KENBO"): 2,
}


class ClearanceStage(str, Enum):
    PACKET_RECEIVED = "packet_received"
    VERIFIED = "verified"
    ENTRY_LODGED = "entry_lodged"
    DUTIES_PAID = "duties_paid"
    CUSTOMS_RELEASE = "customs_release"
    GATE_OUT = "gate_out"


class Milestone(str, Enum):
    BOOKED = "booked"
    LOADED = "loaded"
    DEPARTED = "departed"
    ARRIVED = "arrived"
    CLEARED = "cleared"
    DELIVERED = "delivered"


MILESTONE_ORDER = (
    Milestone.BOOKED,
    Milestone.LOADED,
    Milestone.DEPARTED,
    Milestone.ARRIVED,
    Milestone.CLEARED,
    Milestone.DELIVERED,
)

ALLOWED_TRANSITIONS: dict[Milestone, set[Milestone]] = {
    Milestone.BOOKED: {Milestone.LOADED},
    Milestone.LOADED: {Milestone.DEPARTED},
    Milestone.DEPARTED: {Milestone.ARRIVED},
    Milestone.ARRIVED: {Milestone.CLEARED},
    Milestone.CLEARED: {Milestone.DELIVERED},
    Milestone.DELIVERED: set(),
}


class MilestoneEntry(BaseModel):
    milestone: Milestone
    occurred_at: datetime


def validate_milestone_sequence(entries: list[MilestoneEntry]) -> list[MilestoneEntry]:
    """Reject out-of-order milestones and backwards timestamps."""
    for previous, current in zip(entries, entries[1:], strict=False):
        if previous.milestone != current.milestone:
            if current.milestone not in ALLOWED_TRANSITIONS[previous.milestone]:
                raise ValueError(
                    f"invalid milestone transition: {previous.milestone.value} "
                    f"-> {current.milestone.value}"
                )
        if current.occurred_at < previous.occurred_at:
            raise ValueError(
                f"milestone {current.milestone.value} is timestamped before "
                f"{previous.milestone.value}"
            )
    return entries


class Shipment(SourcedModel):
    """A shipment / clearing file as declared across its documents."""

    shipment_reference: str = Field(min_length=1)
    clearing_file_number: str | None = None
    bill_or_awb_number: str | None = None
    incoterm: str
    transport_mode: TransportMode
    port_of_loading: str | None = Field(default=None, pattern=UNLOCODE_PATTERN)
    port_of_discharge: str | None = Field(default=None, pattern=UNLOCODE_PATTERN)
    vessel_or_flight: str | None = None
    shipper: Party
    consignee: Party
    declared_value: Decimal | None = Field(default=None, ge=0)
    declared_currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    ata_date: date | None = None
    events: list[MilestoneEntry] = Field(default_factory=list)
    clearance_stage: ClearanceStage = ClearanceStage.PACKET_RECEIVED
    free_days_allowed: int | None = Field(
        default=None,
        ge=0,
        description=(
            "Calendar free-storage days from ATA. Defaults to 4 at Mombasa "
            "(KEMBA) by sea or 2 at JKIA (KENBO) by air; can be overridden."
        ),
    )
    daily_demurrage_rate: Decimal | None = Field(default=None, ge=0)

    @model_validator(mode="before")
    @classmethod
    def _apply_free_days_default(cls, values: Any) -> Any:
        if not isinstance(values, dict) or values.get("free_days_allowed") is not None:
            return values
        try:
            mode = TransportMode(values.get("transport_mode"))
        except (TypeError, ValueError):
            return values
        discharge = values.get("port_of_discharge")
        return {
            **values,
            "free_days_allowed": DEFAULT_FREE_DAYS_BY_ROUTE.get((mode, discharge)),
        }

    @field_validator("daily_demurrage_rate")
    @classmethod
    def _daily_rate_precision(cls, value: Decimal | None) -> Decimal | None:
        if value is not None and value.as_tuple().exponent < -2:
            raise ValueError("daily_demurrage_rate has more than 2 decimal places")
        return value

    @field_validator("incoterm")
    @classmethod
    def _incoterm_known(cls, value: str) -> str:
        return normalize_incoterm(value)

    @model_validator(mode="after")
    def _shipment_valid(self) -> Self:
        validate_milestone_sequence(self.events)
        return self


ShipmentFile = Shipment
