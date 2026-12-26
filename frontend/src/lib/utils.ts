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
    export_declaration: "Export declaration",
    draft_bl: "Draft bill of lading",
    freight_invoice: "Freight invoice",
  };
  return labels[documentType] ?? documentType;
}
