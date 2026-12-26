import type {
  ComplianceStatus,
  CreateShipmentInput,
  FieldVerification,
  ImporterClient,
  Session,
  Shipment,
  ShipmentDocument,
  UploadDocumentInput,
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
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body: unknown = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    throw new ApiError(getErrorMessage(body), response.status);
  }

  return body as T;
}

export function getShipments(signal?: AbortSignal): Promise<Shipment[]> {
  return request<Shipment[]>("/api/shipments/", { signal });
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
  return request(`/api/documents/${documentId}/fields/${encodeURIComponent(fieldName)}/${action}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
}

export function createShipment(input: CreateShipmentInput): Promise<Shipment> {
  return request<Shipment>("/api/shipments/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function exportShipmentsCsv(searchParams: URLSearchParams): Promise<Blob> {
  const url = `/shipments/export.csv${searchParams.size ? `?${searchParams}` : ""}`;
  return fetch(url, { credentials: "include" }).then(async (response) => {
    if (!response.ok) {
      throw new ApiError("Could not export the filtered shipment list.", response.status);
    }
    return response.blob();
  });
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
