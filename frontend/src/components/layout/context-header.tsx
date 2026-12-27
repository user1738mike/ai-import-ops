import { ChevronRight, Plus } from "lucide-react";
import { useLocation } from "react-router-dom";

import { Button } from "../ui/button";
import { OmniSearch } from "./omni-search";

const SEGMENT_LABELS: Record<string, string> = {
  shipments: "Control Tower",
  verify: "Document audit",
  "landed-cost": "Landed cost",
  milestones: "Milestones",
  simulator: "Landed-cost simulator",
  billing: "Billing",
};

function breadcrumbFor(pathname: string): string[] {
  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments.map((segment) => {
    if (/^\d+$/.test(segment)) return `#${segment}`;
    return SEGMENT_LABELS[segment] ?? segment.replaceAll("-", " ");
  });
  return crumbs.length ? crumbs : ["Control Tower"];
}

interface ContextHeaderProps {
  onNewPacket: () => void;
}

/** 48px context strip: where you are, one search, one primary action. */
export function ContextHeader({ onNewPacket }: ContextHeaderProps) {
  const { pathname } = useLocation();
  const crumbs = breadcrumbFor(pathname);

  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur">
      <nav aria-label="Breadcrumb" className="min-w-0">
        <ol className="flex min-w-0 items-center gap-1 text-[13px]">
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;
            return (
              <li className="flex min-w-0 items-center gap-1" key={`${crumb}-${index}`}>
                {index > 0 ? (
                  <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                ) : null}
                <span
                  aria-current={last ? "page" : undefined}
                  className={
                    last
                      ? "truncate font-medium text-slate-900"
                      : "truncate text-slate-500"
                  }
                >
                  {crumb}
                </span>
              </li>
            );
          })}
        </ol>
      </nav>
      <div className="flex shrink-0 items-center gap-2">
        <OmniSearch />
        <Button onClick={onNewPacket} variant="primary">
          <Plus aria-hidden="true" />
          New Shipment Packet
        </Button>
      </div>
    </header>
  );
}
