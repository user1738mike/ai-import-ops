# Intentionally broken ACD mismatch pack

This pack is deliberately inconsistent and must not be used as a known-good
packet.

- `commercial_invoice.pdf` states a gross weight of **1300.00 KG**, while the
  other weight-bearing documents state **1200.00 KG**. The checker must flag a
  weight mismatch.
- `export_declaration.pdf` states HS code **847150000** (9 digits), while the
  commercial invoice states the 10-digit HS code **8471500000**. The checker
  must flag the HS code length/format discrepancy.

Run `seed_acd_test_shipment --mismatch` to seed this pack into a test shipment.
