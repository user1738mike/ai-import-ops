import {
  ArrowUpDown,
  Building2,
  ChevronRight,
  FileSearch,
  FileStack,
  Inbox,
  Loader2,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { getShipmentPage } from "../../lib/api";
import { useInbox } from "../../lib/inbox-store";
import { exceptionCount, useTriageSummary } from "../../lib/summary-store";
import type { Session, Shipment } from "../../lib/types";
import { clearanceStageLabels, cn } from "../../lib/utils";
import { useClientFilter } from "../../lib/workspace-store";
import { PortalNotifications } from "./portal-notifications";
import { StatusPill } from "../data/status-pill";
import { buttonVariants } from "../ui/button";
import { Input } from "../ui/input";
import { ShimmerButton } from "../ui/shimmer-button";
import { SidebarTrigger } from "../ui/sidebar";

const DEBOUNCE_MS = 250;

/**
 * Omni-search: one debounced request to the register, keyboard-first, with the
 * same three states as every other surface (loading copy, empty, parsed error).
 */
export function OmniSearch({ className }: { className?: string }) {
  const navigate = useNavigate();
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Shipment[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, []);

  useEffect(() => {
    const trimmed = term.trim();
    if (!trimmed) {
      setResults([]);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      getShipmentPage({ search: trimmed, page_size: 10 }, controller.signal)
        .then((response) => {
          setResults(response.results);
          setActiveIndex(0);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (controller.signal.aborted) return;
          setResults([]);
          setError(
            requestError instanceof Error ? requestError.message : "Search failed.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  const openShipment = useCallback(
    (shipment: Shipment) => {
      setOpen(false);
      setTerm("");
      navigate(`/shipments/${shipment.id}/verify`);
    },
    [navigate],
  );

  const showResults = open && term.trim().length > 0;

  return (
    <div className={cn("relative", className)} ref={containerRef}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-stone-400"
      />
      <Input
        aria-label="Search shipments"
        autoComplete="off"
        className="h-8 w-full min-w-0 border-stone-200 bg-stone-50 pl-8 pr-14 text-xs focus:bg-white"
        onChange={(event) => {
          setTerm(event.currentTarget.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
            event.currentTarget.blur();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((current) => Math.min(current + 1, results.length - 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((current) => Math.max(0, current - 1));
          } else if (event.key === "Enter" && results[activeIndex]) {
            event.preventDefault();
            openShipment(results[activeIndex]!);
          }
        }}
        placeholder="Reference, B/L, invoice, container, importer"
        ref={inputRef}
        role="combobox"
        aria-expanded={showResults}
        aria-controls="omni-search-results"
        value={term}
      />
      <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-stone-200 bg-white px-1 font-mono text-[10px] text-stone-500">
        Ctrl K
      </kbd>

      {showResults ? (
        <div
          className="absolute left-0 top-9 z-40 w-full max-w-[440px] overflow-hidden rounded-md border border-stone-200 bg-white shadow-[0_10px_30px_rgba(28,25,23,0.08)]"
          id="omni-search-results"
          role="listbox"
        >
          {loading ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-stone-500" role="status">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-indigo-600" />
              Searching the register…
            </div>
          ) : error ? (
            <div className="border-l-2 border-red-400 bg-red-50 px-3 py-2.5 text-[12px] text-red-900">
              {error}
            </div>
          ) : results.length === 0 ? (
            <div className="px-3 py-4 text-center text-[12px] text-stone-500">
              No shipment matches “{term.trim()}”.
            </div>
          ) : (
            <ul className="max-h-80 overflow-y-auto py-1">
              {results.map((shipment, index) => (
                <li key={shipment.id}>
                  <Link
                    className={cn(
                      "flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors",
                      index === activeIndex ? "bg-indigo-50" : "hover:bg-stone-50",
                    )}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => openShipment(shipment)}
                    role="option"
                    aria-selected={index === activeIndex}
                    to={`/shipments/${shipment.id}/verify`}
                  >
                    <span className="w-28 shrink-0 font-mono text-[11px] tabular-nums text-indigo-700">
                      {shipment.reference}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-stone-800">
                      {shipment.importer_name}
                    </span>
                    <span className="hidden shrink-0 font-mono text-[10px] tabular-nums text-stone-400 lg:inline">
                      {shipment.bill_or_awb_number || "—"}
                    </span>
                    <StatusPill className="shrink-0" tone="neutral">
                      {clearanceStageLabels[shipment.clearance_stage] ?? shipment.clearance_stage}
                    </StatusPill>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-between border-t border-stone-100 bg-stone-50 px-2.5 py-1 text-[10px] text-stone-500">
            <span className="flex items-center gap-1">
              <ArrowUpDown aria-hidden="true" className="size-3" />
              ↑ ↓ to move · Enter to open
            </span>
            <span className="font-mono tabular-nums">
              {results.length} match{results.length === 1 ? "" : "es"}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface GlobalHeaderProps {
  breadcrumbs: { label: string; to?: string }[];
  onNewPacket: () => void;
  session: Session;
}

// The header's own way in. Same destinations as the rail, so a clerk who
// collapsed the sidebar keeps one-click navigation.
const HEADER_NAV = [
  { href: "/shipments", label: "Shipments", icon: FileStack },
  { href: "/clients", label: "Clients", icon: Building2 },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** 48px global header: breadcrumb + scope pill, primary nav, omni-search. The one profile menu lives in the rail (AccountMenu), never duplicated here. */
export function GlobalHeader({ breadcrumbs, onNewPacket, session }: GlobalHeaderProps) {
  const { clientFilter, setClientFilter } = useClientFilter();
  const { counts: inboxCounts } = useInbox();
  const { counts } = useTriageSummary();
  const pathname = useLocation().pathname;
  const inboxActive = isActive(pathname, "/inbox");
  const inboxWaiting = inboxCounts.waiting;
  const openExceptions = exceptionCount(counts);
  const pin = session.active_workspace?.kra_pin ?? "";
  const pinIsValid = /^[A-Z][0-9]{9}[A-Z]$/.test(pin);

  return (
    <header className="sticky top-0 z-30 flex h-12 min-w-0 shrink-0 items-center gap-3 border-b border-stone-200 bg-white px-3">
      <SidebarTrigger className="md:hidden" />

      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-2">
        <ol className="flex min-w-0 items-center gap-1 text-[12px]">
          {breadcrumbs.map((crumb, index) => {
            const last = index === breadcrumbs.length - 1;
            return (
              <li className="flex min-w-0 items-center gap-1" key={`${crumb.label}-${index}`}>
                {index > 0 ? (
                  <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-stone-300" />
                ) : null}
                {crumb.to && !last ? (
                  <Link
                    className="truncate text-stone-500 transition-colors hover:text-stone-900"
                    to={crumb.to}
                  >
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    aria-current={last ? "page" : undefined}
                    className={cn(
                      "truncate",
                      last ? "font-semibold tracking-tight text-stone-900" : "text-stone-500",
                    )}
                  >
                    {crumb.label}
                  </span>
                )}
              </li>
            );
          })}
        </ol>

        {clientFilter ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 py-0.5 pl-2.5 pr-1 text-[11px] font-semibold tracking-tight text-indigo-800">
            <FileSearch aria-hidden="true" className="size-3" />
            <span className="max-w-40 truncate">{clientFilter.name}</span>
            <button
              aria-label={`Clear importer client filter ${clientFilter.name}`}
              className="grid size-4 place-items-center rounded-full text-indigo-700 transition-colors hover:bg-indigo-100 hover:text-indigo-900"
              onClick={() => setClientFilter(null)}
              type="button"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </span>
        ) : null}
      </nav>

      <nav aria-label="Primary" className="ml-auto hidden shrink-0 items-center gap-0.5 md:flex">
        {HEADER_NAV.map((item) => {
          const active = isActive(pathname, item.href);
          const badge = item.href === "/shipments" ? openExceptions : 0;
          return (
            <Link
              aria-current={active ? "page" : undefined}
              aria-label={item.label}
              className={cn(
                "relative inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:outline-none",
                active
                  ? "bg-stone-100 text-stone-900"
                  : "text-stone-500 hover:bg-stone-50 hover:text-stone-900",
              )}
              key={item.href}
              to={item.href}
            >
              <item.icon aria-hidden="true" className="size-3.5" />
              <span className="hidden xl:inline">{item.label}</span>
              {badge > 0 ? (
                <span className="ml-0.5 rounded-full bg-red-100 px-1.5 font-mono text-[10px] tabular-nums text-red-700">
                  {badge}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>

      <div className="ml-auto flex min-w-0 items-center gap-2 md:ml-3">
        <OmniSearch className="hidden min-w-0 max-w-[380px] flex-1 md:block" />
        <Link
          aria-current={inboxActive ? "page" : undefined}
          aria-label={
            inboxWaiting > 0 ? `Inbox, ${inboxWaiting} messages waiting` : "Inbox"
          }
          className={buttonVariants({
            className: "h-8 px-2 sm:px-3",
            size: "small",
            variant: inboxActive ? "primary" : "outline",
          })}
          to="/inbox"
        >
          <Inbox aria-hidden="true" />
          <span>Inbox</span>
          {inboxWaiting > 0 ? (
            <span
              aria-hidden="true"
              className={cn(
                "ml-0.5 rounded-full px-1.5 font-mono text-[10px] tabular-nums",
                inboxActive
                  ? "bg-white/20 text-white"
                  : "bg-indigo-100 text-indigo-800",
              )}
            >
              {inboxWaiting}
            </span>
          ) : null}
        </Link>
        <PortalNotifications />
        <div className="hidden items-center gap-1.5 rounded-md border border-stone-200 px-2 py-1 lg:flex">
          <span className="max-w-36 truncate text-[11px] font-semibold tracking-tight text-stone-700">
            {session.active_workspace?.name ?? "No workspace"}
          </span>
          {pinIsValid ? (
            <span className="font-mono text-[10px] tabular-nums text-stone-500">{pin}</span>
          ) : (
            <span className="text-[10px] font-medium text-amber-700">PIN not set</span>
          )}
        </div>
        <ShimmerButton className="h-8 shrink-0 px-2 sm:px-3" onClick={onNewPacket}>
          <Plus aria-hidden="true" />
          <span className="hidden sm:inline">New Shipment Packet</span>
        </ShimmerButton>
      </div>
    </header>
  );
}
