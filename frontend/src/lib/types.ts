export type DocumentType =
  | "commercial_invoice"
  | "packing_list"
  | "bill_of_lading"
  | "airway_bill"
  | "export_declaration"
  | "certificate_of_origin"
  | "insurance_certificate"
  | "idf_permit"
  | "freight_invoice";

export type TransportMode = "sea" | "air" | "road" | "rail" | "";

export type ClearanceStage =
  | "packet_received"
  | "verified"
  | "entry_lodged"
  | "duties_paid"
  | "customs_release"
  | "gate_out";

/** The five landing buckets the control tower is organised around. */
export type TriageStatus =
  | "all"
  | "missing_paperwork"
  | "data_mismatches"
  | "demurrage_risk"
  | "ready_to_lodge";

export interface Workspace {
  id: number;
  name: string;
  /** The agency's own KRA PIN; empty until set in Settings. */
  kra_pin?: string;
  /** The caller's role in this workspace (owner | admin | member). */
  role?: string | null;
}

export interface Session {
  authenticated: boolean;
  user: { id: number; username: string; email: string } | null;
  active_workspace: Workspace | null;
  workspaces: Workspace[];
}

export interface ImporterClient {
  id: number;
  name: string;
  email?: string;
  phone?: string;
  tax_id?: string;
  address?: string;
  /** "" when nobody has ranked the client; the queue sorts unranked last. */
  tier?: CustomerTier | "";
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ExtractedField {
  value: string | number | null;
  confidence: number;
  source_snippet: string | null;
  page_number: number | null;
  method: string;
}

export interface SupplierLayoutRef {
  id: number;
  supplier_name: string;
  document_type: DocumentType;
  sample_count: number;
}

export interface SupplierLayout extends SupplierLayoutRef {
  document_type_label: string;
  confidence: string;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

export interface ExtractionRun {
  id: number;
  extractor_used: "llm" | "fallback" | "manual" | "none";
  fields: Record<string, ExtractedField>;
  errors: string[];
  created_at: string;
  supplier_layout: SupplierLayoutRef | null;
  layout_similarity: string | null;
  /** Any extracted value below the review confidence floor (the server's
   * "classifier is unsure" signal behind Mark as new supplier layout). */
  needs_review: boolean;
}

export interface ShipmentDocument {
  id: number;
  shipment: number;
  document_type: DocumentType;
  original_filename: string;
  file_hash: string;
  uploaded_at: string;
  latest_extraction: ExtractionRun | null;
  verification_status?: Record<string, "unconfirmed" | "confirmed" | "overridden">;
  field_verifications?: FieldVerification[];
}

export interface FieldVerification {
  id: number;
  field_name: string;
  status: "confirmed" | "overridden" | "manual";
  unit?: string;
  extracted_value: unknown;
  verified_value: unknown;
  reviewed_by: number | null;
  reviewed_by_username: string | null;
  reviewed_at: string;
  reason: string;
  source_page_number: number | null;
  source_snippet: string;
}

export interface ComplianceStatus {
  shipment_id: number;
  check_run: CheckRun | null;
  missing_document_checklist: {
    document_type: string;
    uploaded: boolean;
    missing: boolean;
  }[];
  discrepancies: Discrepancy[];
  unresolved_discrepancy_count: number;
  unextractable_documents: string[];
  ready_for_lodgement: boolean;
}

export interface DiscrepancyResolution {
  id: number;
  resolution_action:
    | "accept_source_a"
    | "accept_source_b"
    | "accept_recommended"
    | "override";
  accepted_document: string;
  reason: string;
  resolved_by: number | null;
  resolved_by_username: string | null;
  resolved_at: string;
}

export interface Discrepancy {
  /** sha1(code | field_name | sorted document types), stable across re-checks. */
  finding_key: string;
  code: string;
  field_name: string;
  documents: string[];
  message: string;
  values: Record<string, unknown>;
  severity: string;
  /** Missing documents and missing fields are repaired, never acknowledged. */
  resolvable: boolean;
  unresolved: boolean;
  resolution: DiscrepancyResolution | null;
}

export interface ConsistencyCheckPayload {
  check_type: "arithmetic" | "plausibility";
  field_name: string;
  passed: boolean;
  message: string;
}

export interface DocumentConsistencyReport {
  checks: ConsistencyCheckPayload[];
  checked: number;
  failed: number;
  failures: string[];
}

/**
 * What the reconciliation copilot would accept for one finding. A null
 * recommendation is a valid answer: the pattern library has not seen this pair
 * often enough, and the card falls back to asking the clerk.
 */
export interface DiscrepancyRecommendation {
  finding_key: string;
  field_name: string;
  documents: string[];
  recommended_document_type: string | null;
  /** A ratio from `Decimal`, never re-derived here. */
  confidence: string;
  reasons: string[];
  weaker_document: string | null;
  sample_count: number;
  min_samples: number;
  pattern: {
    importer_name: string;
    supplier_name: string;
    hs_code: string;
    field_name: string;
    document_type: string;
    usually_correct_document_type: string;
    sample_count: number;
    disagreement_count: number;
    confidence: string;
  } | null;
  consistency: Record<string, DocumentConsistencyReport>;
  generated_at: string;
}

export interface PatternFlagResponse {
  flag: {
    id: number;
    finding_key: string;
    field_name: string;
    documents: string[];
    correct_document_type: string;
    recommended_document_type: string;
    agreed: boolean;
    note: string;
    flagged_by_username: string | null;
    flagged_at: string;
  };
  pattern_entry: {
    id: number;
    importer_name: string;
    supplier_name: string;
    hs_code: string;
    field_name: string;
    document_type: string;
    usually_correct_document_type: string;
    sample_count: number;
    disagreement_count: number;
    /** A ratio from `Decimal`, never re-derived here. */
    confidence: string;
    last_seen_at: string;
  };
  recommendation: DiscrepancyRecommendation;
}

export interface FailureDetail {
  code: string;
  message: string;
  documents: string[];
  values: Record<string, unknown>;
}

export interface FieldResult {
  field_name: string;
  passed: boolean;
  values: Record<string, unknown>;
  failures: FailureDetail[];
}

export interface CheckResult {
  rules_version: string;
  checked_at: string;
  passed: boolean;
  field_results: FieldResult[];
  missing_documents: string[];
  input_documents: Record<string, string>;
  field_values: Record<string, Record<string, unknown>>;
  failures: FailureDetail[];
  unextractable_documents: string[];
  extraction_run_ids: Record<string, number>;
}

export interface CheckRun {
  id: number;
  rules_version: string;
  passed: boolean;
  stale: boolean;
  result: CheckResult;
  created_at: string;
}

/** Server-computed audit posture: nothing here is guessed on the client. */
export interface ShipmentAuditStatus {
  has_check: boolean;
  mismatch_count: number;
  unresolved_mismatch_count: number;
  unresolved_count: number;
  missing_document_types: DocumentType[];
  unextractable_document_types: DocumentType[];
  ready_to_lodge: boolean;
}

export type FreeDaysStatus = "awaiting_ata" | "overdue" | "tight" | "healthy";

export interface ShipmentFreeDays {
  ata_date: string | null;
  free_days_allowed: number | null;
  free_days_remaining: number | null;
  days_overdue: number;
  status: FreeDaysStatus;
}

export interface Shipment {
  id: number;
  reference: string;
  importer_name: string;
  importer_client: number | null;
  bill_or_awb_number: string;
  transport_mode: TransportMode;
  incoterm: string;
  port_of_loading: string;
  port_of_discharge: string;
  ata_date: string | null;
  free_days_allowed: number | null;
  daily_demurrage_rate: string | null;
  clearance_stage: ClearanceStage;
  /** True when the inbox opened this file itself: it asks for a review. */
  created_from_inbox: boolean;
  created_at: string;
  documents: ShipmentDocument[];
  /**
   * Documents removed from this packet. The file is gone; this is what the
   * audit trail keeps so the shipment can still answer for it.
   */
  document_deletions?: DocumentDeletionRecord[];
  /** The live client-portal link, or null when nothing is shared. */
  client_link?: ClientPortalLink | null;
  latest_check: CheckRun | null;
  audit_status: ShipmentAuditStatus;
  free_days: ShipmentFreeDays;
}

export interface DocumentDeletionRecord {
  document_id: number;
  document_type: DocumentType;
  document_type_label: string;
  original_filename: string;
  file_hash: string;
  uploaded_by_username: string | null;
  uploaded_at: string | null;
  deleted_by_username: string | null;
  deleted_at: string;
}

export interface TriageCounts {
  all_active: number;
  missing_paperwork: number;
  data_mismatches: number;
  demurrage_risk: number;
  ready_to_lodge: number;
}

export interface PaginationMeta {
  count: number;
  page: number;
  page_size: number;
  total_pages: number;
  showing_from: number;
  showing_to: number;
}

export interface ShipmentListResponse {
  summary: TriageCounts;
  pagination: PaginationMeta;
  filters: {
    search: string;
    status: TriageStatus;
    transport_mode: string;
    port_of_discharge: string;
    clearance_stage: string;
    importer_client: string;
  };
  results: Shipment[];
}

export interface ShipmentSummaryResponse {
  counts: TriageCounts;
  filters: Record<string, string>;
  generated_at: string;
}

/** Distinct register values behind the control-tower toolbar selects. */
export interface ShipmentFacets {
  ports_of_discharge: { code: string; shipments: number }[];
  transport_modes: { value: string; label: string; shipments: number }[];
  clearance_stages: { value: string; label: string; shipments: number }[];
  generated_at: string;
}

export interface CreateShipmentInput {
  reference: string;
  importer_name: string;
  importer_client?: number | null;
  bill_or_awb_number?: string;
  transport_mode?: TransportMode;
  incoterm?: string;
  port_of_loading?: string;
  port_of_discharge?: string;
  ata_date?: string | null;
  free_days_allowed?: number | null;
}

export interface UploadDocumentInput {
  document_type: DocumentType;
  file: File;
}

export interface IngestDocument {
  document_type: DocumentType;
  file: File;
}

export interface IngestShipmentInput {
  importer_name: string;
  reference?: string;
  importer_client?: number | null;
  bill_or_awb_number?: string;
  transport_mode?: TransportMode;
  incoterm?: string;
  port_of_loading?: string;
  port_of_discharge?: string;
  ata_date?: string | null;
  free_days_allowed?: number | null;
  /** File the packet and return extracted fields without running the audit;
   * the check runs on approval via POST /api/shipments/{id}/check/. */
  defer_check?: boolean;
  documents: IngestDocument[];
}

export interface ShipmentPatchInput {
  importer_name?: string;
  importer_client?: number | null;
  bill_or_awb_number?: string;
  transport_mode?: TransportMode;
  incoterm?: string;
  port_of_loading?: string;
  port_of_discharge?: string;
  ata_date?: string | null;
  free_days_allowed?: number | null;
  daily_demurrage_rate?: string | null;
}

export interface IngestShipmentResponse {
  shipment: Shipment;
  /** Null only when the ingest deferred the audit (?defer_check=true). */
  check_run: CheckRun | null;
  documents_uploaded: number;
}

/* ---------------------------------------------------------------- Block D -- */

export interface MilestoneStage {
  stage: ClearanceStage;
  label: string;
  status: "completed" | "current" | "pending";
  occurred_at: string | null;
  actor: string | null;
  note: string;
}

export interface MilestoneHistoryRow {
  stage: ClearanceStage;
  label: string;
  actor: string | null;
  occurred_at: string;
  note: string;
}

export interface MilestonePayload {
  shipment_id: number;
  reference: string;
  current_stage: ClearanceStage;
  stages: MilestoneStage[];
  next_stage: ClearanceStage | null;
  blockers: { code: string; message: string }[];
  is_final: boolean;
  check: { rules_version: string; checked_at: string; passed: boolean } | null;
  days_in_stage: number;
  history: MilestoneHistoryRow[];
  advanced?: boolean;
}

export interface MonetaryDemurrage {
  days_overdue: number;
  daily_rate: string;
  amount: string;
  currency: string;
}

export interface DemurragePayload {
  ata_date: string | null;
  free_days_allowed: number | null;
  free_days_remaining: number | null;
  days_overdue: number;
  status: FreeDaysStatus;
  daily_demurrage_rate: string | null;
  demurrage_configured: boolean;
  monetary_demurrage: MonetaryDemurrage | null;
  notice: string;
}

export interface ExportGate {
  key: "discrepancies" | "documents" | "valuation" | "preflight";
  label: string;
  passed: boolean;
  detail: string;
}

export interface ExportBlocker {
  code: string;
  message: string;
}

export interface ExportDownload {
  key: "customs_entry_csv" | "audit_report" | "cost_summary";
  label: string;
  format: string;
  url: string;
  enabled: boolean;
}

export interface ExportPack {
  shipment_id: number;
  reference: string;
  ready: boolean;
  blockers: ExportBlocker[];
  gates: ExportGate[];
  check_rules_version: string | null;
  checked_at: string | null;
  preflight_status: PreflightOverallStatus | null;
  preflight_checked_at: string | null;
  generated_at: string;
  downloads: ExportDownload[];
}

export type PreflightOverallStatus = "blocked" | "warned" | "clear";

export type PreflightSeverity = "blocker" | "warning" | "info";

export type PreflightCheckStatus = "pass" | "warn" | "fail" | "skipped";

/** One row of the KRA pre-flight report, cited to the file it was read from. */
export interface PreflightFinding {
  check: string;
  severity: PreflightSeverity;
  message: string;
  document_type: string;
  field_name: string;
  page_number: number | null;
  value: string | null;
  skipped: boolean;
}

export interface PreflightCheck {
  key: string;
  label: string;
  status: PreflightCheckStatus;
  findings: number;
  detail: string;
}

export interface PreflightReport {
  id: number;
  shipment_id: number;
  reference: string;
  overall_status: PreflightOverallStatus;
  rules_version: string;
  created_at: string;
  created_by: string | null;
  counts: { blockers: number; warnings: number; info: number };
  checks: PreflightCheck[];
  blockers: PreflightFinding[];
  warnings: PreflightFinding[];
  info: PreflightFinding[];
}

export interface KesBreakdown {
  exchange_rate: string;
  rate_source: string;
  rate_date: string;
  cif: string;
  import_duty: string;
  excise: string;
  idf: string;
  rdl: string;
  vat: string;
  clearing_total: string;
  total: string;
  per_unit: string;
}

export interface ValuationTotals {
  currency: string;
  incoterm: string;
  fob: string;
  freight: string;
  insurance: string;
  cif: string;
  import_duty: string;
  excise: string;
  idf: string;
  rdl: string;
  vat: string;
  clearing_total: string;
  total: string;
  per_unit: string;
  kes: KesBreakdown | null;
  idf_floor_applied?: boolean;
  warnings: string[];
}

export interface ValuationLine {
  line_number: number;
  description: string;
  quantity: string;
  unit: string;
  unit_price: string;
  hs_code: string;
  hs_description: string;
  duty_rate: string;
  excise_rate: string;
  line_fob: string;
  cif_share: string;
  import_duty: string;
  excise: string;
  taxes_total: string;
}

export interface ClearingCharge {
  description: string;
  currency: string;
  amount: string;
}

export interface LandedCostValuation {
  id: number;
  shipment: number | null;
  converted_shipment: number | null;
  currency: string;
  incoterm: string;
  freight: string;
  insurance: string;
  exchange_rate: string | null;
  rate_source: string;
  rate_date: string | null;
  totals: ValuationTotals;
  calculated_at: string;
  created_at: string;
  fx_required: boolean;
  cet_duty_bands: string[];
  lines: ValuationLine[];
  clearing_charges: ClearingCharge[];
}

export interface LandedCostResponse {
  shipment_id?: number;
  valuation: LandedCostValuation | null;
  fx_required: boolean;
  cet_duty_bands: string[];
}

export interface TariffEntry {
  hs_code: string;
  description: string;
  section: string;
  duty_rate: string | null;
  duty_rate_configured: boolean;
  excise_rate: string | null;
}

export interface TariffSearchResponse {
  query: string;
  count: number;
  results: TariffEntry[];
  cet_duty_bands: string[];
  nomenclature: {
    source: string;
    dataset: string;
    hs6_entries: number;
    rates: string;
  };
}

export interface ValuationLineInput {
  description: string;
  quantity: string;
  unit: string;
  unit_price: string;
  hs_code: string;
  duty_rate?: string | null;
  excise_rate?: string | null;
  non_excisable?: boolean;
}

export interface ValuationInput {
  currency: string;
  incoterm: string;
  freight: string;
  insurance: string;
  exchange_rate: string | null;
  rate_source: string;
  rate_date: string | null;
  lines: ValuationLineInput[];
  clearing_charges: ClearingCharge[];
}

export interface SimulationResponse {
  valuation: LandedCostValuation;
}

export interface QuoteConversionResponse {
  shipment_id: number;
  shipment_reference: string;
  valuation: LandedCostValuation;
}

export type ComplianceStatusLabel = "ready" | "blocked" | "not_audited";

export interface BillingShipmentRow {
  id: number;
  reference: string;
  importer_name: string;
  processed_at: string;
  documents_audited: number;
  compliance_status: ComplianceStatusLabel;
  billing_status: "included" | "per_shipment" | "unconfigured";
}

export interface BillingUsage {
  workspace: { id: number; name: string } | null;
  plan: {
    configured: boolean;
    tier: string | null;
    label: string;
    subscription_amount: string | null;
    per_shipment_amount: string | null;
    currency: string | null;
    cycle_day: number | null;
  };
  cycle: { start: string; end: string; processed_shipments: number };
  comparison: {
    previous_cycle: { start: string; end: string; processed_shipments: number };
    delta: number;
  };
  fee: {
    configured: boolean;
    total: string | null;
    currency: string | null;
    message: string;
  };
  shipments: BillingShipmentRow[];
}

export interface MeResponse extends Session {
  profile: { company_name: string; phone: string };
  plan: BillingUsage["plan"];
  usage: { processed_shipments: number; cycle_start: string; cycle_end: string };
}

/* ---------------------------------------------------------------- inbox -- */

export type InboxSource = "imap" | "forward";

export type InboxStatus = "unprocessed" | "classified" | "matched" | "dismissed";

export interface InboxExtractionEvidence {
  field_name: string;
  value: string | number | boolean;
  confidence: number | null;
  page_number: number | null;
  source_snippet: string | null;
  bounding_box?: unknown;
}

export interface InboxAttachment {
  id: number;
  filename: string;
  file_size: number;
  content_type: string;
  file_hash: string;
  /** Blank when the classifier refused to choose — never a default type. */
  document_type: DocumentType | "";
  document_type_label: string;
  /** Null when no verdict was reached; the screen says so rather than 0. */
  classification_confidence: number | null;
  processing_status?: string;
  processing_error?: string;
  reclassified_by?: string | null;
  reclassified_at?: string | null;
  extraction_run?: number | null;
  extraction_evidence?: InboxExtractionEvidence[];
  preview_url: string;
  created_at: string;
}

export interface InboxSuggestedMatch {
  shipment_id: number;
  reference: string;
  importer_name: string;
  confidence: number;
  /** The identifier that produced the suggestion, e.g. "B/L MSCU9048210 matches". */
  reason: string;
  basis: "bill_of_lading" | "container" | "invoice" | "importer";
  label: string;
  supporting_identifiers?: string[];
  conflicting_identifiers?: string[];
}

export interface InboxExtractedMetadata {
  importer_name: string;
  supplier_name: string;
  bill_or_awb_number: string;
  container_numbers: string[];
  invoice_numbers: string[];
  port_of_loading: string;
  port_of_discharge: string;
  eta_date: string;
  ata_date: string;
  sources: Record<string, number | null>;
}

export interface InboxMessage {
  id: number;
  source: InboxSource;
  from_email: string;
  subject: string;
  received_at: string;
  attachment_count: number;
  status: InboxStatus;
  processing_status?: string;
  processing_error?: string;
  processed_at?: string | null;
  matched_shipment: number | null;
  suggested_match: InboxSuggestedMatch | null;
  candidate_matches?: InboxSuggestedMatch[];
  extracted_metadata?: InboxExtractedMetadata;
  attachments: InboxAttachment[];
  created_at: string;
}

export interface InboxCounts {
  unprocessed: number;
  waiting: number;
  needs_review?: number;
  matched?: number;
  dismissed?: number;
  attachments: number;
  /** Waiting packets whose background processing has not finished. */
  processing_pending?: number;
  /** Waiting packets with a processing failure a clerk can retry. */
  processing_failed?: number;
  /** Extra waiting attachments repeating a hash already in the queue. */
  duplicate_attachments?: number;
  can_view_dismissed?: boolean;
}

export interface InboxActivityEvent {
  /** received | classified | matched | shipment_created | manual_correction | processing_failed */
  kind: string;
  occurred_at: string;
  title: string;
  detail: string;
  message_id: number | null;
  attachment_id: number | null;
  shipment_id: number | null;
  shipment_reference: string;
}

export interface InboxShipmentGroupMessage {
  id: number;
  subject: string;
  from_email: string;
  received_at: string;
  status: InboxStatus;
  attachment_count: number;
}

export interface InboxShipmentGroup {
  key: string;
  shipment_id: number | null;
  reference: string;
  importer_name: string;
  /** Weakest suggested-match confidence in the group; null when no shipment claimed it. */
  grouping_confidence: number | null;
  completeness_percent: number;
  document_slots_present: number;
  document_slot_count: number;
  document_types_present: string[];
  missing_document_labels: string[];
  message_count: number;
  document_count: number;
  latest_received_at: string;
  messages: InboxShipmentGroupMessage[];
}

export interface InboxPagination {
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
  has_next: boolean;
  has_previous: boolean;
  next_page: number | null;
  previous_page: number | null;
}

export interface InboxListResponse {
  results: InboxMessage[];
  counts: InboxCounts;
  pagination?: InboxPagination;
}

export interface InboxSettings {
  mode: "forward" | "imap";
  forward_address: string;
  imap: {
    host: string;
    port: number | null;
    security_mode?: "ssl" | "starttls" | "plain";
    username: string;
    password_set: boolean;
  };
  imap_configured: boolean;
  last_ingested_at: string | null;
}

/* ------------------------------------------------------------------ queue -- */

export type ExceptionType =
  | "discrepancy"
  | "missing_document"
  | "unextractable_document"
  | "audit_pending";

export type QueueSort = "money_at_risk" | "free_days" | "customer_tier";

export type CustomerTier = "A" | "B" | "C";

export interface QueueRecommendation {
  kind: string;
  /** The document type the engine would accept. */
  document: string;
  reason: string;
  /** A ratio as a string: 0.00–1.00, never a float. */
  confidence: string;
}

/** One unresolved exception — the unit the queue actually works in. */
export interface ExceptionRow {
  exception_key: string;
  exception_type: ExceptionType;
  exception_label: string;
  detail: string;
  shipment_id: number;
  shipment_ref: string;
  importer: string;
  customer_tier: CustomerTier | null;
  field_name: string | null;
  documents: DocumentType[];
  /** Evidence: the value each document carries for the conflicted field. */
  values: Record<string, string>;
  resolvable: boolean;
  /** Money is a string so no float ever touches a rate or an accrual. */
  money_at_risk: string | null;
  money_at_risk_currency: string | null;
  /** True when exposure exists that the file cannot price (no valuation/FX). */
  money_at_risk_unpriced: boolean;
  duty_at_risk: string | null;
  demurrage_at_risk: string | null;
  free_days_remaining: number | null;
  days_overdue: number;
  blocked: boolean;
  recommended_action: QueueRecommendation | null;
  recommendation_confidence: string | null;
}

export interface QueueSummary {
  total: number;
  by_type: Record<ExceptionType, number>;
  blocked: number;
  tier_a: number;
  with_recommendation: number;
  /** Rows whose money at risk could not be priced. */
  unpriced: number;
  priced_rows: number;
  exposure: { currency: string; amount: string };
}

export interface QueueFiltersEcho {
  min_money_at_risk: string | null;
  max_free_days: number | null;
  blocked_only: boolean;
  customer_tier: CustomerTier | null;
}

export interface QueueResponse {
  rows: ExceptionRow[];
  summary: QueueSummary;
  sort: QueueSort;
  filters: QueueFiltersEcho;
  generated_at: string;
}

export type BulkAcceptStatus = "accepted" | "skipped" | "failed";

export interface BulkAcceptResult {
  exception_key: string;
  status: BulkAcceptStatus;
  message: string;
  resolution_id: number | null;
}

export interface BulkAcceptResponse {
  results: BulkAcceptResult[];
  accepted: number;
  skipped: number;
  failed: number;
  threshold: string;
}

/* ------------------------------------------------------------ client portal */

export interface ClientPortalLink {
  id: number;
  token: string;
  portal_path: string;
  is_active: boolean;
  created_at: string;
  revoked_at: string | null;
  last_viewed_at: string | null;
  /** Present on the create/rotate answer only. */
  rotated?: boolean;
}

export interface PortalStageStep {
  value: ClearanceStage;
  label: string;
  state: "done" | "current" | "upcoming";
  reached_at: string | null;
}

export interface PortalBlocker {
  code: string;
  /** One plain-English sentence, already written for a client. */
  sentence: string;
}

export interface PortalDocumentType {
  document_type: DocumentType;
  label: string;
}

export interface PortalCostFigure {
  key: string;
  label: string;
  amount: string;
}

export interface PortalLandedCost {
  available: boolean;
  currency: string;
  computed_at: string | null;
  figures: PortalCostFigure[];
  total: string | null;
  per_unit: string | null;
  charges: { description: string; currency: string; amount: string }[];
  note: string;
}

export interface PortalAuditEntry {
  stage: ClearanceStage;
  label: string;
  sentence: string;
  occurred_at: string;
}

export interface PortalQuestion {
  body: string;
  asked_by_name: string;
  created_at: string;
  answered_at: string | null;
}

export interface PortalPayload {
  agency: { name: string; kra_pin: string };
  shipment: {
    reference: string;
    importer_name: string;
    transport_mode: TransportMode;
    transport_mode_label: string;
    bill_or_awb_number: string;
    incoterm: string;
    port_of_discharge: string;
    ata_date: string | null;
  };
  stage: {
    value: ClearanceStage;
    label: string;
    index: number;
    total: number;
    steps: PortalStageStep[];
  };
  blockers: PortalBlocker[];
  missing_documents: PortalDocumentType[];
  received_documents: (PortalDocumentType & { uploaded_at: string })[];
  upload_options: PortalDocumentType[];
  landed_cost: PortalLandedCost | null;
  audit_trail: PortalAuditEntry[];
  questions: PortalQuestion[];
  shared_at: string;
}

export interface PortalUploadResult {
  id: number;
  document_type: DocumentType;
  label: string;
  filename: string;
  uploaded_at: string;
}

export type AgentNotificationKind = "portal_upload" | "portal_question";

export interface AgentNotification {
  id: number;
  shipment_id: number;
  shipment_reference: string;
  kind: AgentNotificationKind;
  kind_label: string;
  title: string;
  body: string;
  actor_label: string;
  created_at: string;
  read_at: string | null;
  unread: boolean;
}

export interface NotificationFeed {
  unread_count: number;
  notifications: AgentNotification[];
}
