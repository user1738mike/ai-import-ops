# Core Shipment & Document Schemas (Block 1)

Pydantic v2 domain schemas use `Decimal` for money/weight/quantity values and
preserve field-level source citations. Django models persist workspaces,
shipments, uploaded documents, and append-only field-verification events.
Source modules: `apps/documents/schemas.py`, `apps/shipments/schemas.py`,
`apps/accounts/models.py`, `apps/shipments/models.py`, and
`apps/documents/models.py`.

Incoterm vocabulary (`INCOTERMS`, `normalize_incoterm`) lives in
`apps/documents/schemas.py` and is re-exported by
`apps/shipments/schemas.py`.

## Shipment / Clearing File (`apps.shipments.schemas.Shipment`)

| Field | Type | Rules |
| --- | --- | --- |
| shipment_reference | str | required, non-empty |
| clearing_file_number | str? | optional |
| bill_or_awb_number | str? | optional transport document number |
| incoterm | str | must be in `INCOTERMS` (Incoterms 2020 set); upper-cased |
| transport_mode | TransportMode | enum: sea / air / road / rail |
| port_of_loading, port_of_discharge | str? | UN/LOCODE pattern `^[A-Z]{2}[A-Z0-9]{3}$` (e.g. KEMBA) |
| vessel_or_flight | str? | optional |
| shipper, consignee | Party | required |
| declared_value | Decimal? | >= 0 |
| declared_currency | str? | `^[A-Z]{3}$` |
| ata_date | date? | actual arrival date |
| events | list[MilestoneEntry] | validated by `validate_milestone_sequence` |
| clearance_stage | ClearanceStage | packet_received / verified / entry_lodged / duties_paid / customs_release / gate_out |
| free_days_allowed | int? | Calendar days from ATA; 4 only for sea arriving at Mombasa (`KEMBA`), 2 only for air arriving at JKIA (`KENBO`); explicit override allowed; unknown routes unset |
| daily_demurrage_rate | Decimal? | no default; monetary demurrage remains unavailable until explicitly entered |

Milestone state machine: `BOOKED -> LOADED -> DEPARTED -> ARRIVED -> CLEARED
-> DELIVERED` (`MILESTONE_ORDER`, `ALLOWED_TRANSITIONS`). Consecutive repeats
are no-ops; any skipped edge raises; timestamps must be non-decreasing.
The newer clearance-stage enum is separate from this transport-event sequence.
The free-day route defaults are also applied when a persisted Django shipment
is saved with its mode and destination. Monetary storage charges are not
calculated by this block.

The Django `Shipment` model is tenant-aware through nullable workspace and
importer-client foreign keys. Nullable workspace supports existing pre-tenant
records; those records remain visible only to their original creator. New
workspace shipments are visible to workspace members and are filtered by the
active workspace.
`ShipmentFile` is an exported alias for the Pydantic and Django `Shipment`
types, preserving the existing model/table name while exposing the Block 1
domain name.

## Commercial Invoice (`apps.documents.schemas.CommercialInvoice`)

Header: invoice_number, issue_date, currency (`^[A-Z]{3}$`), incoterm
(optional; membership-validated and upper-cased), seller/buyer
Party, lines (>= 1), subtotal, freight, insurance, other_charges, total (all
Decimal >= 0, <= 2 dp). Validations: unique line numbers; subtotal equals sum
of line totals within `INVOICE_TOTAL_TOLERANCE` (0.05); total equals subtotal
+ freight + insurance + other_charges within 0.05.

Line (`CommercialInvoiceLine`): line_number (>= 1), product_name,
**hs_code matching `^\d{10}$`** (Kenya ACD requirement), quantity (Decimal >
0, <= 3 dp), unit, unit_price (>= 0, <= 4 dp), line_total (>= 0, <= 2 dp);
quantity x unit_price must match line_total within 0.05.

## Packing List (`apps.documents.schemas.PackingList`)

Header: packing_list_number, referenced_invoice_numbers, items (>= 1),
total_packages (int, exact sum of item counts), total_net_weight /
total_gross_weight (Decimal, <= 3 dp, must equal item sums within
`WEIGHT_TOTAL_TOLERANCE` 0.005), total_cbm (<= 6 dp, must equal sum of item
cbm within `CBM_TOLERANCE` 0.0001 when item cbm values exist).

Item (`PackingListItem`): marks_and_numbers, package_count (>= 1),
net_weight / gross_weight (Decimal > 0, <= 3 dp; gross >= net),
dimensions (length/width/height > 0), cbm (>= 0, <= 6 dp; must equal
length x width x height / 1,000,000 within 0.0001 when both present).

## Bill of Lading / Airway Bill (`apps.documents.schemas`)

Shared `TransportDocument`: document_number, shipper Party (required),
consignee Party (required), notify_party (optional), declared_gross_weight
(Decimal > 0, <= 3 dp), declared_package_count (>= 1), issue_date.

`BillOfLading` adds port_of_loading, port_of_discharge, vessel_name,
optional membership-validated incoterm, and containers (>= 1) where every number must satisfy ISO 6346: owner-code format
`^[A-Z]{4}[0-9]{7}$`, category letter U/J/Z, and a matching checksum digit
computed by `container_check_digit` (letter values 10..38 skipping 11/22/33,
weights 2^position mod 11, 10 -> 0).

`AirwayBill` adds flight_number and validates document_number against
IATA format `^\d{3}-?\d{8}$`.

## Document identity and field review (`apps.documents.schemas`)

The document-type enum is built from the nine canonical types in
`apps/documents/taxonomy.py` (commercial invoice, packing list, bill of
lading, airway bill, export declaration, certificate of origin, insurance
certificate, IDF/permit, freight invoice) and is asserted to match it. Upload
and extraction serve all nine; see [[canonical-document-taxonomy]] for the
ordering, labels, and legacy aliases.

`ShipmentDocumentField` carries an extracted value, optional source snippet,
1-based page number, confidence score in `[0, 1]`, and optional PDF-point
bounding box. Review status is `unconfirmed`, `confirmed`, or `overridden`;
confirmation requires reviewer and timestamp, and an override also requires a
reason. `ShipmentDocument` groups typed fields with document identity,
filename, upload timestamp, and optional SHA-256 file hash.

`BoundingBox` requires non-negative coordinates with positive width and
height. `SourceCitation(document_id, page >= 1, confidence Decimal in [0, 1])`
also accepts an optional bounding box. Existing sourced schemas retain
`citations: dict[field_name -> SourceCitation]` and `citation_for(field)`.
Persisted `DocumentFieldVerification` rows keep each review event, actor,
timestamp, extracted and verified value, confidence, source page/snippet,
bounding box, and override reason.
