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
  };
  return labels[documentType] ?? documentType;
}
