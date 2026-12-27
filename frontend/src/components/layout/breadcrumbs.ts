import type { PageMeta } from "./page-meta";

export interface Crumb {
  label: string;
  to?: string;
}

const SEGMENT_LABELS: Record<string, string> = {
  shipments: "Control Tower",
  verify: "Document Audit",
  "landed-cost": "Landed Cost",
  milestones: "Milestones",
  simulator: "Cost Simulator",
  billing: "Billing & Usage",
  clients: "Importer Clients",
  settings: "Settings",
};

/** One clickable trail: Control Tower / SHP-… / Document Audit. */
export function breadcrumbsFor(pathname: string, meta: PageMeta): Crumb[] {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return [{ label: "Control Tower", to: "/shipments" }];

  const crumbs: Crumb[] = [];
  let path = "";
  segments.forEach((segment, index) => {
    path += `/${segment}`;
    const isShipmentId = /^\d+$/.test(segment) && segments[0] === "shipments";
    const isLast = index === segments.length - 1;

    if (isShipmentId) {
      crumbs.push({
        label: meta.reference ?? `#${segment}`,
        to: isLast ? undefined : path,
      });
      return;
    }

    const label = isLast && meta.title ? meta.title : SEGMENT_LABELS[segment] ?? segment;
    crumbs.push({ label, to: isLast ? undefined : path });
  });

  return crumbs;
}
