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
}

export interface ExtractedField {
  value: string | number | null;
  confidence: number;
  source_snippet: string | null;
  page_number: number | null;
  method: string;
}

export interface ExtractionRun {
  id: number;
  extractor_used: "llm" | "fallback" | "manual" | "none";
  fields: Record<string, ExtractedField>;
  errors: string[];
  created_at: string;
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
  resolution_action: "accept_source_a" | "accept_source_b" | "override";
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
  created_at: string;
  documents: ShipmentDocument[];
  latest_check: CheckRun | null;
  audit_status: ShipmentAuditStatus;
  free_days: ShipmentFreeDays;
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
  };
  results: Shipment[];
}

export interface ShipmentSummaryResponse {
  counts: TriageCounts;
  filters: Record<string, string>;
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
  documents: IngestDocument[];
}

export interface IngestShipmentResponse {
  shipment: Shipment;
  check_run: CheckRun;
  documents_uploaded: number;
}
