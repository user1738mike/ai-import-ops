# Landed cost composition

Landed cost = CIF value + Import Duty + Excise + IDF + RDL + VAT + clearing
fees. The customs value excludes invoice `other_charges` and derives from
the Incoterm: CIF-family totals already include freight and insurance, so
they are used as-is; FOB/EXW-family invoices add freight and insurance to
the goods subtotal. Duty and excise are HS-code dependent and computed per
invoice line against that line's share of CIF; IDF (0.025), RDL (0.015) and
VAT (0.16) are value-based. Every amount is a `Decimal` quantized to two
places with ROUND_HALF_UP, and the reported total is the exact sum of its
components. Implemented in [[hs-lookup-and-landed-cost-calculator]].
