# KRA pre-flight (Submission simulator)

The pre-flight that stands between a finished packet and a lodged entry: eight
deterministic checks run over the documents the extractor read and the valuation
the operator saved, one verdict, and a report where every row names the document,
the field, and the page it was read from.

## Contract

| Action | Endpoint | Payload |
| --- | --- | --- |
| Run the checks | `POST /api/shipments/{id}/preflight/` | `201` — the report, as below |
| The report that speaks for this file | `GET /api/shipments/{id}/preflight/latest/` | the same report, or `404` |
| Download it | `GET /api/shipments/{id}/export/preflight-report/` | `{reference}-preflight-report.json` |

The report is `{id, shipment_id, reference, overall_status, rules_version,
created_at, created_by, counts{blockers,warnings,info}, checks[8], blockers[],
warnings[], info[]}`. Every item — blocker, warning or info — carries `check`,
`severity`, `message`, `document_type`, `field_name`, `page_number`, `value`,
`skipped`. `rules_version` is `kra_preflight_v1`.

Each run is a `PreflightRun` row (shipment FK, `created_by`, `created_at`,
`overall_status`, `result` JSON), so a verdict can be re-read, downloaded and
compared later. The check list is append-only history; "the latest" is the newest
row, and `GET .../latest/` answers `404 No KRA pre-flight has run for this
shipment yet.` before the first one.

## The three states

`blocked` — any blocker. `warned` — no blocker, at least one warning. `clear` —
neither. A check that *cannot* run is a blocker, never a silent pass: a missing
valuation, an unextractable document, or a missing field makes the check say so
and the file cannot be exported. Warnings never close the export gate; blockers
always do.

A check that does not apply is `skipped` (an info row): an air shipment has no
container numbers and no ocean bill of lading, so those two checks say they were
skipped rather than passing on an empty set.

## The eight checks (`apps/shipments/services/preflight.py`)

| Key | What it decides | Blocker when | Warning when |
| --- | --- | --- | --- |
| `hs_code_in_cet` | The declared HS code is ten digits, in the EAC CET, and every valued line is declared | Not ten digits, not in the CET, or a valued line has no ten-digit declaration | The code has no configured CET duty band |
| `description_tariff_match` | The product description is English and shares a word with its tariff line | The description is not English (`is_english`: Latin script and at least one ASCII word) | It shares no keyword with the subheading, heading or chapter wording |
| `idf_number_format` | The IDF/permit number is the shape an IDF number is | The packet has no IDF, or the number lacks the `IDF` prefix / 6–29 characters after it | — |
| `container_iso6346` | Every container number on the transport document passes ISO 6346 | A number fails the check digit or the owner-code shape | The document carries no container number |
| `bl_number_format` | The B/L number is a bill number, and which carrier it names | Shorter than 5 or longer than 30 characters, fewer than 3 digits, or not `A–Z0–9` plus `-/ ` | The SCAC prefix is not in the carrier table (the row still reports that it could not name a carrier) |
| `customs_value_reconciliation` | FOB + freight + insurance equals the declared customs value | The invoice total differs from the valuation's FOB by more than 5%, the declared CIF differs from FOB + freight + insurance by more than 5%, or the freight invoice disagrees with the valuation's freight | — |
| `declared_value_band` | The declared unit value sits inside the band for this HS6, origin and currency | — (an anomaly is a warning by spec) | Outside `median ± max(3·MAD, 25%·median)` over at least 3 prior lines |
| `importer_pin` | The importer's KRA PIN is active and names the consignee | No importer on file, a PIN that is not `^[A-Z][0-9]{9}[A-Z]$`, an inactive importer, or a consignee the importer does not name | — |

Values that are not checked at all, and why:

- **The ten-digit code comes from the documents, not the valuation.** The
  landed-cost engine stores the six-digit nomenclature key (`LineResult.hs_code`
  = the HS6, because that is what a duty rate hangs off), so the ten digits the
  ACD wants can only come from the commercial invoice or the export declaration.
  Check 1 validates what those documents say and then proves each valued line is
  declared by one of them.
- **No historical-value table was invented.** The band is built from
  `ValuationLine` rows already in the database that share the six-digit HS code,
  the `port_of_loading` and the currency. Below `MIN_HISTORY_LINES = 3` it
  reports how many comparable lines it found and passes no judgement (`a band
  needs 3`), because a band drawn from one line is a guess.
- **No KRA-PIN field was invented on `ImporterClient`.** The check reads `tax_id`
  against `KRA_PIN_PATTERN` and blocks "No KRA PIN is on file." rather than
  fabricating one; `is_active` is the "active" half.
- **The carrier table is a naming aid, not a rule.** `CARRIER_SCAC` holds eight
  prefixes (MAEU Maersk, MSCU MSC, CMDU CMA CGM, ONEY ONE, HLCU Hapag-Lloyd,
  COSU COSCO, EGLV Evergreen, OOLU OOCL). An unknown prefix is an info row, not a
  blocker: no rule was invented to say a number is wrong because a table is short.
- **English means Latin script.** `is_english` rejects a description with no
  ASCII word, which is what a Chinese-only product name looks like; it is not a
  language detector and does not pretend to be.

## Citations

Every row points somewhere. A check that cites a field passes it explicitly; one
that speaks about the file as a whole takes its anchor from `CHECK_CITATIONS`
(the invoice's `hs_code` for check 1, the IDF document for check 3, …), so no
report row is ever a message with no place to look. The page is then read from
the cited document's own `DocumentFieldState`, which is why six of the eight rows
on a clean packet carry `p.1` and the two record-level facts —
`shipment.bill_or_awb_number` and `importer_client.tax_id` — carry `null`: the
B/L number and the PIN live on a row, not on a PDF. The frontend renders a
"Page N" button only when the row has a real page, and that button moves the
workbench's viewer to the page and pins the field. The live run is what caught
this: the first version filled the document and field from the table but left
`page_number` null, so the most important rows were un-jumpable.

## The export gate

`export_readiness` gained a fourth gate, `preflight`:

- no `PreflightRun` → gate fails with the blocker `preflight_not_run`;
- a blocked run → gate fails with one blocker per finding, coded
  `preflight:<check>` (e.g. `preflight:container_iso6346`), the finding's own
  message carried through;
- warned or clear → the gate passes; a warning is stated in the gate detail
  ("2 pre-flight warning(s), no blocker.") and never disables a download.

The payload also carries `preflight_status` and `preflight_checked_at`, so the
dialog can say which verdict it is obeying. `downloadExportPack` in
`frontend/src/lib/api.ts` throws the server's own blocker text, and
`RESOLVE_LINKS` maps both `preflight` and `preflight_not_run` to the workbench.

## Frontend

- **Header** (`features/shipments/shipment-file-shell.tsx`): "Run KRA pre-flight"
  primary button, disabled while in flight, and a status pill
  `Pre-flight: Clear / Warned / Blocked` — `not run` in neutral before the first
  run, because a verdict that does not exist is not a verdict. The pill is a
  button: it opens the last report instead of forcing a re-run.
- **Report dialog** (`features/shipments/preflight-report-dialog.tsx`): the
  verdict pill, rules version, who ran it and when; Blockers (red), Warnings
  (amber) and Info (indigo) as three lists with a count each; each row's message
  plus `document_type · field_name · p.N` and a "Page N" button; "Download
  pre-flight report"; "Run again"; the emerald "All clear — no blockers" state
  when the verdict is `clear`; and the eight checks with their `pass / warn /
  fail / skipped` status so a passing file can be read, not just trusted.
- **Jump**: a row click closes the dialog, pushes `/shipments/{id}/verify` and
  hands the workbench a `PreflightFocus {documentType, fieldName, pageNumber,
  nonce}` through the outlet context; `verify-page.tsx` reacts to the nonce,
  selects that document, moves the viewer to the page, pins the field and selects
  its row in the audit column.
- **Export dialog**: the fourth gate appears with the others; a blocked verdict
  lists each pre-flight blocker with a "Resolve" link to `/verify`, and the
  footer states the pre-flight verdict and when it was checked.

## Proving it

`apps/shipments/tests/test_preflight.py` (36 tests) runs the clean packet once
(clear, eight passes, eight info rows) and then each check on one deliberate
defect — bad HS length, unknown HS6, non-English description, no tariff keyword,
malformed IDF, missing IDF document, bad container check digit, a second bad
container in a list, a malformed B/L number, a SCAC naming, a declared value the
parts do not add up to, freight the declared CIF cannot explain, a unit value
outside a real band, a band below the 3-line gate, a bad PIN, an inactive
importer, a mismatched consignee — plus the `404`/`201` paths, tenant scoping,
persistence of the actor, the JSON download, the four export-gate cases
(blocked / warned / not run), the skipped ocean checks on an air shipment, and a
reviewer's corrected container number clearing the check on the next run.
`test_export_pack_api.py` keeps the clean packet exportable, and
`test_a_row_that_names_a_document_field_carries_its_page` pins the citation rule.
Earlier the band cited `line_fob`, a valuation field that no document carries;
it now cites the invoice's `unit_price`, which is the value it actually judges.

Frontend: `shipment-file-shell.test.tsx` (6) covers the pill's "not run" state,
the blocked verdict, running from the header, the disabled button while in
flight, the jump hand-off and the download; `export-pack-dialog.test.tsx` (3)
covers clear / blocked / never-run with the "Resolve" link and disabled
downloads; `verify-page.test.tsx` gained the cited-page jump.

## The live run (2026-12-27)

A file-backed SQLite database (`DATABASE_URL=sqlite:////tmp/livesmoke.sqlite3`,
`migrate` applying `0008_preflightrun` from scratch), a seeded clerk and importer
(PIN `P051234567X`), and six real PDFs uploaded through `POST
/api/shipments/{id}/documents/` — the text PDFs built by the extraction tests'
own generator, so every field is genuinely extracted with a page citation.

- **Clean packet** `SHP-2026-0901`: audit passes, valuation saves, `export-pack`
  is `ready: false` with the single blocker `preflight_not_run`; the pre-flight
  answers `clear` (8 passes, 8 info rows); `latest` returns the saved run; the
  report downloads as `SHP-2026-0901-preflight-report.json` (5,019 bytes);
  `export-pack` then reads `ready: true` with all three downloads enabled and the
  entry CSV answers `200`.
- **Blocked packet** `SHP-2026-0903`: a nine-digit HS code and a container number
  with a bad check digit give two blockers, each with its page —
  `hs_code '853710001' is not the ten digits` (`commercial_invoice.hs_code p.1`)
  and `container number checksum mismatch: 'MSKU9048210'`
  (`bill_of_lading.container_number p.1`). The export gate adds
  `preflight:hs_code_in_cet` and `preflight:container_iso6346` beside the two
  cross-document HS mismatches, every download reads `enabled: false`, and the
  CSV answers `409` with all four blockers.
- **The terminal itself**, driven in jsdom against that API over a cookie-aware
  fetch: signing in from `/shipments/1/verify` returns to the file, the header
  pill reads `Pre-flight: Clear`, the report opens on "All clear — no blockers",
  a "Page 1" row closes the dialog and pins `hs code · Page 1` in the workbench;
  on `SHP-2026-0903` the pill reads `Pre-flight: Blocked`, both blockers appear,
  and the export dialog shows the failed gate, the "Resolve" links and three
  disabled downloads.

Limits that remain: no browser binary in this sandbox, so the visual result is
judged in jsdom rather than by screenshot, and the smoke database lives in `/tmp`
(this sandbox has no Postgres): the preview on `:4173` proxies to it, and it
holds only the seeded packets.
