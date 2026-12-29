import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...values: ClassValue[]): string {
  return twMerge(clsx(values));
}

export function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeZone: "Africa/Nairobi",
  }).format(new Date(value));
}

export function documentTypeLabel(documentType: string): string {
  const labels: Record<string, string> = {
    commercial_invoice: "Commercial invoice",
    packing_list: "Packing list",
    bill_of_lading: "Bill of lading",
    airway_bill: "Airway bill",
    export_declaration: "Export declaration",
    certificate_of_origin: "Certificate of origin",
    insurance_certificate: "Insurance certificate",
    idf_permit: "IDF / permit",
    freight_invoice: "Freight invoice",
    shipment: "Shipment file",
    importer_client: "Importer record",
  };
  return labels[documentType] ?? documentType;
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-KE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Nairobi",
  }).format(new Date(value));
}

export function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat("en-KE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Nairobi",
    hour12: false,
  }).format(new Date(value));
}

export function initialsOf(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "??";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

export const transportModeLabels: Record<string, string> = {
  sea: "Sea",
  air: "Air",
  road: "Road",
  rail: "Rail",
  "": "Unset",
};

export const clearanceStageLabels: Record<string, string> = {
  packet_received: "Packet received",
  verified: "Verified",
  entry_lodged: "Entry lodged",
  duties_paid: "Duties paid",
  customs_release: "Customs release",
  gate_out: "Gate out",
};

export const freeDaysCopy: Record<string, string> = {
  awaiting_ata: "Awaiting ATA",
  healthy: "Within free days",
  tight: "Free days running out",
  overdue: "Over free days",
};
