import type {
  AgentNotification,
  BillingUsage,
  ClientPortalLink,
  NotificationFeed,
  PortalPayload,
  PortalUploadResult,
  CheckRun,
  ComplianceStatus,
  DocumentType,
  CreateShipmentInput,
  DemurragePayload,
  ExportPack,
  FieldVerification,
  IngestShipmentInput,
  IngestShipmentResponse,
  ImporterClient,
  InboxListResponse,
  InboxMessage,
  InboxActivityEvent,
  InboxSettings,
  InboxShipmentGroup,
  LandedCostResponse,
  PreflightReport,
  BulkAcceptResponse,
  CustomerTier,
  DiscrepancyRecommendation,
  PatternFlagResponse,
  QueueResponse,
  QueueSort,
  MeResponse,
  MilestonePayload,
  QuoteConversionResponse,
  Session,
  Shipment,
  ShipmentPatchInput,
  ShipmentDocument,
  ShipmentFacets,
  ShipmentListResponse,
  ShipmentSummaryResponse,
  SimulationResponse,
  SupplierLayout,
  TariffSearchResponse,
  TriageStatus,
  UploadDocumentInput,
  ValuationInput,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function getErrorMessage(body: unknown): string {
  if (typeof body === "string" && body.trim()) {
    return body;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "The server returned an unexpected error.";
  }

  const details = Object.entries(body).flatMap(([field, value]) => {
    const messages = Array.isArray(value) ? value : [value];
    return messages
      .filter((message): message is string => typeof message === "string")
      .map((message) => (field === "detail" ? message : `${field}: ${message}`));
  });

  return details.join(" ") || "The server returned an unexpected error.";
}

function csrfToken(): string | null {
  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("csrftoken="));
  return cookie ? decodeURIComponent(cookie.slice("csrftoken=".length)) : null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const csrf = method === "GET" || method === "HEAD" ? null : csrfToken();
  const headers = new Headers(init?.headers);
  if (csrf) headers.set("X-CSRFToken", csrf);
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
    cache: init?.cache ?? "no-store",
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body: unknown = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/api/accounts/auth/")) {
      const next = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/login?next=${encodeURIComponent(next)}`);
    }
    throw new ApiError(getErrorMessage(body), response.status);
  }

  return body as T;
}

export interface ShipmentListParams {
  status?: TriageStatus;
  search?: string;
  transport_mode?: string;
  port_of_discharge?: string;
  clearance_stage?: string;
  importer_client?: number | null;
  page?: number;
  page_size?: number;
}

type QueryValues = Record<string, string | number | boolean | null | undefined>;

/** Any params object with scalar values; the list and the queue both use it. */
function toQuery(params: object): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params) as [string, QueryValues[string]][]) {
    if (value === undefined || value === null || value === "" || value === "all") continue;
    query.set(key, String(value));
  }
  return query;
}

export function getShipmentPage(
  params: ShipmentListParams,
  signal?: AbortSignal,
): Promise<ShipmentListResponse> {
  const query = toQuery(params);
  const suffix = query.size ? `?${query.toString()}` : "";
  return request<ShipmentListResponse>(`/api/shipments/${suffix}`, { signal });
}

export function getShipmentSummary(
  params: { importer_client?: number | null } = {},
  signal?: AbortSignal,
): Promise<ShipmentSummaryResponse> {
  const query = toQuery(params);
  const suffix = query.size ? `?${query.toString()}` : "";
  return request<ShipmentSummaryResponse>(`/api/shipments/summary/${suffix}`, { signal });
}

/** Distinct ports, modes, and stages that actually occur in this workspace. */
export function getShipmentFacets(signal?: AbortSignal): Promise<ShipmentFacets> {
  return request<ShipmentFacets>("/api/shipments/facets/", { signal });
}

/**
 * The worklist, already ordered by the server. No pagination on purpose: the
 * list is bounded by how many files are actually in the clearing process, and a
 * worklist that pages hides work.
 */
export function getExceptionQueue(
  params: {
    sort?: QueueSort;
    min_money_at_risk?: string;
    max_free_days?: string;
    blocked_only?: "true" | "";
    customer_tier?: CustomerTier | "";
  } = {},
  signal?: AbortSignal,
): Promise<QueueResponse> {
  const query = toQuery(params);
  const suffix = query.size ? `?${query.toString()}` : "";
  return request<QueueResponse>(`/api/queue/${suffix}`, { signal });
}

export function bulkAcceptQueue(exceptionKeys: string[]): Promise<BulkAcceptResponse> {
  return request<BulkAcceptResponse>("/api/queue/bulk-accept/", {
    method: "POST",
    body: JSON.stringify({ exception_keys: exceptionKeys }),
  });
}

export function getShipment(id: number, signal?: AbortSignal): Promise<Shipment> {
  return request<Shipment>(`/api/shipments/${id}/`, { signal });
}

export function getSession(signal?: AbortSignal): Promise<Session> {
  return request<Session>("/api/accounts/auth/session/", { signal });
}

export async function signIn(username: string, password: string): Promise<Session> {
  await request<{ detail: string }>("/api/accounts/auth/csrf/");
  return request<Session>("/api/accounts/auth/login/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

export async function createAccount(input: {
  username: string;
  email: string;
  password: string;
  company_name: string;
}): Promise<Session> {
  await request<{ detail: string }>("/api/accounts/auth/csrf/");
  return request<Session>("/api/accounts/auth/register/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function signOut(): Promise<void> {
  return request<void>("/api/accounts/auth/logout/", { method: "POST" });
}

export function activateWorkspace(id: number): Promise<Session> {
  return request<Session>(`/api/accounts/workspaces/${id}/activate/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export function getImporterClients(signal?: AbortSignal): Promise<ImporterClient[]> {
  return request<ImporterClient[]>("/api/accounts/importer-clients/", { signal });
}

export function createImporterClient(input: {
  name: string;
  email?: string;
  phone?: string;
  tax_id?: string;
  address?: string;
}): Promise<ImporterClient> {
  return request<ImporterClient>("/api/accounts/importer-clients/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function setImporterClientTier(
  id: number,
  tier: CustomerTier | "",
): Promise<ImporterClient> {
  return request<ImporterClient>(`/api/accounts/importer-clients/${id}/`, {
    method: "PATCH",
    body: JSON.stringify({ tier }),
  });
}

export function archiveImporterClient(id: number): Promise<void> {
  return request<void>(`/api/accounts/importer-clients/${id}/`, { method: "DELETE" });
}

/**
 * Remove a filed source document from a shipment that is still being prepared.
 *
 * The server answers 409 once the entry has been lodged: a filed declaration
 * keeps its evidence, and a correction goes in as a new upload instead.
 */
export function deleteDocument(documentId: number): Promise<void> {
  return request<void>(`/api/documents/${documentId}/`, {
    method: "DELETE",
  });
}

export interface DevAcdSeedResult {
  id: number;
  reference: string;
  passed: boolean;
  stale: boolean;
  missing_documents: string[];
  discrepancies: {
    code: string | null;
    field_name: string | null;
    message: string | null;
    documents: string[];
    values: Record<string, unknown>;
  }[];
}

export function seedAcdTestShipment(mode: "good" | "mismatch"): Promise<DevAcdSeedResult> {
  return request<DevAcdSeedResult>("/api/dev/seed-acd/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
}

export function deleteAcdTestShipments(): Promise<{ deleted: string[] }> {
  return request<{ deleted: string[] }>("/api/dev/seed-acd/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ delete: true }),
  });
}

export function getComplianceStatus(
  shipmentId: number,
  signal?: AbortSignal,
): Promise<ComplianceStatus> {
  return request<ComplianceStatus>(`/api/compliance/shipments/${shipmentId}/`, {
    signal,
  });
}

export function runComplianceCheck(shipmentId: number): Promise<ComplianceStatus> {
  return request<ComplianceStatus>(`/api/compliance/shipments/${shipmentId}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export async function reviewField(
  documentId: number,
  fieldName: string,
  action: "confirm" | "correct" | "override",
  input?: { verified_value?: unknown; reason?: string },
): Promise<{ verification: FieldVerification }> {
  return request(
    `/api/documents/${documentId}/fields/${encodeURIComponent(fieldName)}/${action}/`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {}),
    },
  );
}

export function createShipment(input: CreateShipmentInput): Promise<Shipment> {
  return request<Shipment>("/api/shipments/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/** Save shipment-metadata corrections made during intake review. */
export function updateShipment(
  shipmentId: number,
  patch: ShipmentPatchInput,
): Promise<Shipment> {
  return request<Shipment>(`/api/shipments/${shipmentId}/`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

/** Run the ACD compliance check now, on approval — POST /api/shipments/{id}/check/. */
export function runShipmentCheck(shipmentId: number): Promise<CheckRun> {
  return request<CheckRun>(`/api/shipments/${shipmentId}/check/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

/** Queue a labelled packet: one form post, one shipment, one audit run. */
export function ingestShipment(
  input: IngestShipmentInput,
): Promise<IngestShipmentResponse> {
  const body = new FormData();
  body.set("importer_name", input.importer_name);
  if (input.reference) body.set("reference", input.reference);
  if (input.importer_client) body.set("importer_client", String(input.importer_client));
  if (input.bill_or_awb_number) body.set("bill_or_awb_number", input.bill_or_awb_number);
  if (input.transport_mode) body.set("transport_mode", input.transport_mode);
  if (input.incoterm) body.set("incoterm", input.incoterm);
  if (input.port_of_loading) body.set("port_of_loading", input.port_of_loading);
  if (input.port_of_discharge) body.set("port_of_discharge", input.port_of_discharge);
  if (input.ata_date) body.set("ata_date", input.ata_date);
  if (input.free_days_allowed !== null && input.free_days_allowed !== undefined) {
    body.set("free_days_allowed", String(input.free_days_allowed));
  }
  for (const document of input.documents) {
    body.append("document_types", document.document_type);
  }
  for (const document of input.documents) {
    body.append("files", document.file);
  }

  const suffix = input.defer_check ? "?defer_check=true" : "";
  return request<IngestShipmentResponse>(`/api/shipments/ingest/${suffix}`, {
    method: "POST",
    body,
  });
}

export async function exportShipmentsCsv(params: ShipmentListParams): Promise<Blob> {
  const query = toQuery(params);
  const suffix = query.size ? `?${query.toString()}` : "";
  const response = await fetch(`/api/shipments/export/${suffix}`, {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text();
    throw new ApiError(
      body.trim() || "Could not export the filtered register.",
      response.status,
    );
  }
  return response.blob();
}

export function uploadDocument(
  shipmentId: number,
  input: UploadDocumentInput,
): Promise<ShipmentDocument> {
  const body = new FormData();
  body.set("document_type", input.document_type);
  body.set("file", input.file);

  return request<ShipmentDocument>(`/api/shipments/${shipmentId}/documents/`, {
    method: "POST",
    body,
  });
}

/* ---------------------------------------------------------------- Block D -- */

export function getMe(signal?: AbortSignal): Promise<MeResponse> {
  return request<MeResponse>("/api/accounts/auth/me/", { signal });
}

export function getMilestones(
  shipmentId: number,
  signal?: AbortSignal,
): Promise<MilestonePayload> {
  return request<MilestonePayload>(`/api/shipments/${shipmentId}/stage/`, { signal });
}

export function advanceStage(
  shipmentId: number,
  input: { target_stage?: string; note?: string } = {},
): Promise<MilestonePayload> {
  return request<MilestonePayload>(`/api/shipments/${shipmentId}/stage/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function getDemurrageSettings(
  shipmentId: number,
  signal?: AbortSignal,
): Promise<DemurragePayload> {
  return request<DemurragePayload>(`/api/shipments/${shipmentId}/demurrage-settings/`, {
    signal,
  });
}

export function updateWorkspace(
  workspaceId: number,
  input: { name?: string; kra_pin?: string },
): Promise<{ id: number; name: string; kra_pin: string; role: string | null }> {
  return request(`/api/accounts/workspaces/${workspaceId}/`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function updateDemurrageSettings(
  shipmentId: number,
  input: {
    ata_date?: string | null;
    free_days_allowed?: number | null;
    daily_demurrage_rate?: string | null;
  },
): Promise<DemurragePayload> {
  return request<DemurragePayload>(`/api/shipments/${shipmentId}/demurrage-settings/`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function getExportPack(
  shipmentId: number,
  signal?: AbortSignal,
): Promise<ExportPack> {
  return request<ExportPack>(`/api/shipments/${shipmentId}/export-pack/`, { signal });
}

const EXPORT_PATHS = {
  customs_entry_csv: "csv",
  audit_report: "audit-report",
  cost_summary: "cost-summary",
} as const;

export async function downloadExportPack(
  shipmentId: number,
  kind: keyof typeof EXPORT_PATHS,
): Promise<Blob> {
  const response = await fetch(
    `/api/shipments/${shipmentId}/export/${EXPORT_PATHS[kind]}/`,
    { credentials: "include" },
  );
  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const body: unknown = contentType.includes("application/json")
      ? await response.json()
      : await response.text();
    const blockers =
      typeof body === "object" && body !== null && "blockers" in body
        ? (body as { blockers: { message: string }[] }).blockers
        : [];
    throw new ApiError(
      blockers.length
        ? blockers.map((blocker) => blocker.message).join(" ")
        : getErrorMessage(body),
      response.status,
    );
  }
  return response.blob();
}

/** Run the eight KRA pre-flight checks and persist the verdict. */
export function runPreflight(shipmentId: number): Promise<PreflightReport> {
  return request<PreflightReport>(`/api/shipments/${shipmentId}/preflight/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}

/** The pre-flight that speaks for this file, or `null` when none has run. */
export async function getLatestPreflight(
  shipmentId: number,
  signal?: AbortSignal,
): Promise<PreflightReport | null> {
  try {
    return await request<PreflightReport>(
      `/api/shipments/${shipmentId}/preflight/latest/`,
      { signal },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function downloadPreflightReport(shipmentId: number): Promise<Blob> {
  const response = await fetch(`/api/shipments/${shipmentId}/export/preflight-report/`, {
    credentials: "include",
  });
  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const body: unknown = contentType.includes("application/json")
      ? await response.json()
      : await response.text();
    throw new ApiError(getErrorMessage(body), response.status);
  }
  return response.blob();
}

export function getLandedCost(
  shipmentId: number,
  signal?: AbortSignal,
): Promise<LandedCostResponse> {
  return request<LandedCostResponse>(`/api/shipments/${shipmentId}/landed-cost/`, {
    signal,
  });
}

export function saveLandedCost(
  shipmentId: number,
  input: ValuationInput,
): Promise<LandedCostResponse> {
  return request<LandedCostResponse>(`/api/shipments/${shipmentId}/landed-cost/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function searchTariffs(
  query: string,
  signal?: AbortSignal,
): Promise<TariffSearchResponse> {
  const params = new URLSearchParams({ q: query });
  return request<TariffSearchResponse>(`/api/tariffs/search/?${params}`, { signal });
}

export function simulateLandedCost(input: ValuationInput): Promise<SimulationResponse> {
  return request<SimulationResponse>("/api/simulator/landed-cost/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function convertQuote(input: {
  quote_id: number;
  importer_name: string;
  transport_mode?: string;
  importer_client?: number | null;
}): Promise<QuoteConversionResponse> {
  return request<QuoteConversionResponse>("/api/simulator/convert-to-shipment/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function getBillingUsage(signal?: AbortSignal): Promise<BillingUsage> {
  return request<BillingUsage>("/api/billing/usage/", { signal });
}

export function getSupplierLayouts(signal?: AbortSignal): Promise<SupplierLayout[]> {
  return request<SupplierLayout[]>("/api/settings/layouts/", { signal });
}

export function deleteSupplierLayout(layoutId: number): Promise<void> {
  return request<void>(`/api/settings/layouts/${layoutId}/`, { method: "DELETE" });
}

export function relearnSupplierLayout(layoutId: number): Promise<SupplierLayout> {
  return request<SupplierLayout>(`/api/settings/layouts/${layoutId}/relearn/`, {
    method: "POST",
  });
}

export function markDocumentLayout(documentId: number): Promise<SupplierLayout> {
  return request<SupplierLayout>("/api/settings/layouts/from-document/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ document_id: documentId }),
  });
}

export function resolveDiscrepancy(
  shipmentId: number,
  findingKey: string,
  input:
    | {
        resolution_action: "accept_source_a" | "accept_source_b" | "override";
        reason?: string;
      }
    | {
        /** The clerk-facing way to say it; the server maps it to an action. */
        accept: "doc_a" | "doc_b" | "recommended";
        reason?: string;
      },
): Promise<{ resolution: unknown }> {
  return request(
    `/api/shipments/${shipmentId}/discrepancies/${encodeURIComponent(findingKey)}/resolve/`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function getDiscrepancyRecommendation(
  shipmentId: number,
  findingKey: string,
  signal?: AbortSignal,
): Promise<DiscrepancyRecommendation> {
  return request<DiscrepancyRecommendation>(
    `/api/shipments/${shipmentId}/discrepancies/${encodeURIComponent(findingKey)}/recommendation/`,
    { signal },
  );
}

export function flagDiscrepancyPattern(
  shipmentId: number,
  findingKey: string,
  input: { correct_document_type: string; note?: string },
): Promise<PatternFlagResponse> {
  return request<PatternFlagResponse>(
    `/api/shipments/${shipmentId}/discrepancies/${encodeURIComponent(findingKey)}/flag-pattern/`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function addManualField(
  documentId: number,
  input: {
    field_name: string;
    verified_value: unknown;
    unit?: string;
    reason: string;
    source_page_number?: number;
    source_snippet?: string;
  },
): Promise<{ verification: FieldVerification }> {
  return request(`/api/documents/${documentId}/fields/manual/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/* ------------------------------------------------------------------ inbox -- */

export interface InboxListParams {
  q?: string;
  status?: "waiting" | "unprocessed" | "needs_review" | "matched" | "dismissed" | "all";
  page?: number;
  page_size?: number;
}

export function getInbox(
  params: InboxListParams | AbortSignal = {},
  signal?: AbortSignal,
): Promise<InboxListResponse> {
  const actualSignal = params instanceof AbortSignal ? params : signal;
  const values = params instanceof AbortSignal ? {} : params;
  const query = toQuery(values);
  const suffix = query.size ? `?${query.toString()}` : "";
  return request<InboxListResponse>(`/api/inbox/${suffix}`, { signal: actualSignal });
}

export function getInboxMessage(
  messageId: number,
  signal?: AbortSignal,
): Promise<InboxMessage> {
  return request<InboxMessage>(`/api/inbox/${messageId}/`, { signal });
}

export function getInboxShipmentGroups(
  signal?: AbortSignal,
): Promise<InboxShipmentGroup[]> {
  return request<InboxShipmentGroup[]>("/api/inbox/groups/", { signal });
}

export function getInboxActivity(
  limit = 30,
  signal?: AbortSignal,
): Promise<InboxActivityEvent[]> {
  return request<InboxActivityEvent[]>(`/api/inbox/activity/?limit=${limit}`, { signal });
}

export function retryInboxMessage(messageId: number): Promise<InboxMessage> {
  return request<InboxMessage>(`/api/inbox/${messageId}/retry/`, { method: "POST" });
}

export function createShipmentFromInbox(
  messageId: number,
  input: {
    attachment_ids?: number[];
    importer_name?: string;
    reference?: string;
    bill_or_awb_number?: string;
    port_of_loading?: string;
    port_of_discharge?: string;
    ata_date?: string;
  } = {},
): Promise<{ shipment: Shipment; message: InboxMessage }> {
  return request(`/api/inbox/${messageId}/create-shipment/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function attachInboxMessage(
  messageId: number,
  input: { shipment_id: number; attachment_ids?: number[] },
): Promise<{ shipment: Shipment; documents_attached: number; message: InboxMessage }> {
  return request(`/api/inbox/${messageId}/attach/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function reclassifyInboxAttachment(
  attachmentId: number,
  documentType: DocumentType,
): Promise<{ attachment: InboxMessage["attachments"][number]; suggested: string }> {
  return request(`/api/inbox/attachments/${attachmentId}/reclassify/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ document_type: documentType }),
  });
}

export function dismissInboxMessage(messageId: number): Promise<void> {
  return request<void>(`/api/inbox/${messageId}/`, { method: "DELETE" });
}

export function getInboxSettings(signal?: AbortSignal): Promise<InboxSettings> {
  return request<InboxSettings>("/api/accounts/inbox-settings/", { signal });
}

export function updateInboxSettings(input: {
  mode?: "forward" | "imap";
  disconnect?: boolean;
  imap?: {
    host?: string;
    port?: number | null;
    security_mode?: "ssl" | "starttls" | "plain";
    username?: string;
    password?: string;
  };
}): Promise<InboxSettings> {
  return request<InboxSettings>("/api/accounts/inbox-settings/", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function testInboxSettingsConnection(input: {
  imap?: {
    host?: string;
    port?: number | null;
    security_mode?: "ssl" | "starttls" | "plain";
    username?: string;
    password?: string;
  };
}): Promise<{ ok: boolean; message: string }> {
  return request("/api/accounts/inbox-settings/test-connection/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/* ------------------------------------------------------------ client portal */

/**
 * Create the shareable link, or rotate it. Rotation is deliberately not a
 * separate verb: handing out a second link must not silently leave the first
 * one alive, because a leaked URL is the reason this button gets pressed.
 */
export function createClientLink(shipmentId: number): Promise<ClientPortalLink> {
  return request<ClientPortalLink>(`/api/shipments/${shipmentId}/client-link/`, {
    method: "POST",
  });
}

export function revokeClientLink(shipmentId: number): Promise<ClientPortalLink> {
  return request<ClientPortalLink>(`/api/shipments/${shipmentId}/client-link/`, {
    method: "DELETE",
  });
}

/** The public page. No session: the token is the whole authorisation. */
export function getPortal(token: string, signal?: AbortSignal): Promise<PortalPayload> {
  return request<PortalPayload>(`/api/portal/${token}/`, { signal });
}

export function uploadToPortal(
  token: string,
  input: { document_type: DocumentType; file: File },
): Promise<PortalUploadResult> {
  const body = new FormData();
  body.set("document_type", input.document_type);
  body.set("file", input.file);
  return request<PortalUploadResult>(`/api/portal/${token}/upload/`, {
    method: "POST",
    body,
  });
}

export function askPortalQuestion(
  token: string,
  input: { body: string; asked_by_name?: string },
): Promise<{ body: string; asked_by_name: string; created_at: string }> {
  return request(`/api/portal/${token}/question/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function getNotifications(signal?: AbortSignal): Promise<NotificationFeed> {
  return request<NotificationFeed>("/api/notifications/", { signal });
}

export function markNotificationsRead(): Promise<{ unread_count: number; marked: number }> {
  return request(`/api/notifications/read/`, { method: "POST" });
}

export type { AgentNotification };
