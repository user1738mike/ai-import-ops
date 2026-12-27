import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  Bell,
  Boxes,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronsLeft,
  ChevronsRight,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  FilePlus2,
  FileWarning,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Search,
} from "lucide-react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import {
  activateWorkspace,
  exportShipmentsCsv,
  getImporterClients,
  getShipments,
  signOut,
} from "../../lib/api";
import type { DocumentType, ImporterClient, Session, Shipment } from "../../lib/types";
import { readSidebarCollapsed, writeSidebarCollapsed } from "../../lib/sidebar-state";
import { ShipmentPacketSheet } from "./shipment-packet-sheet";

type Triage = "all" | "missing" | "mismatches" | "demurrage" | "ready";
type Period = "all" | "week" | "month";

interface ShipmentState {
  missing: boolean;
  mismatchCount: number;
  exception: boolean;
  ready: boolean;
  demurrageRisk: boolean;
  freeDaysRemaining: number | null;
  daysOverdue: number;
}

const requiredDocuments: DocumentType[] = ["commercial_invoice", "export_declaration", "draft_bl", "freight_invoice"];
const stageLabels: Record<string, string> = {
  packet_received: "Packet received",
  verified: "Verified",
  entry_lodged: "Entry lodged",
  duties_paid: "Duties paid",
  customs_release: "Customs release",
  gate_out: "Gate out",
};

function getShipmentState(shipment: Shipment): ShipmentState {
  const result = shipment.latest_check?.result;
  const uploaded = new Set(shipment.documents.map((document) => document.document_type));
  const missingByUpload = requiredDocuments.some((type) => !uploaded.has(type));
  const missingByCheck = (result?.missing_documents?.length ?? 0) > 0;
  const failures = result?.failures ?? [];
  const mismatchCount = failures.filter((failure) => failure.code === "mismatch").length;
  const unextractable = (result?.unextractable_documents?.length ?? 0) > 0;
  const missing = missingByUpload || missingByCheck;
  const exception = missing || mismatchCount > 0 || unextractable || (shipment.latest_check !== null && !shipment.latest_check.passed);
  const ready = Boolean(shipment.latest_check?.passed && !exception);
  let freeDaysRemaining: number | null = null;
  let daysOverdue = 0;
  if (shipment.ata_date && shipment.free_days_allowed !== null) {
    const arrival = new Date(`${shipment.ata_date}T00:00:00`);
    const deadline = new Date(arrival);
    deadline.setDate(deadline.getDate() + shipment.free_days_allowed);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const daysUntil = Math.ceil((deadline.getTime() - today.getTime()) / 86_400_000);
    freeDaysRemaining = Math.max(daysUntil, 0);
    daysOverdue = Math.max(-daysUntil, 0);
  }
  return {
    missing,
    mismatchCount,
    exception,
    ready,
    demurrageRisk: freeDaysRemaining !== null && freeDaysRemaining <= 2,
    freeDaysRemaining,
    daysOverdue,
  };
}

function matchSearch(shipment: Shipment, query: string): boolean {
  if (!query) return true;
  const extracted = shipment.documents.flatMap((document) => {
    const fields = document.latest_extraction?.fields ?? {};
    return [fields.invoice_number?.value, fields.container_number?.value].filter(Boolean).map(String);
  });
  return [shipment.reference, shipment.importer_name, shipment.bill_or_awb_number, shipment.port_of_loading, shipment.port_of_discharge, ...extracted]
    .join(" ").toLocaleLowerCase().includes(query.toLocaleLowerCase());
}

function LoadingTable() {
  return <div aria-busy="true" aria-label="Loading shipments" className="p-5" role="status">
    <div className="space-y-4">{[0, 1, 2, 3, 4].map((row) => <div className="grid grid-cols-7 gap-4" key={row}>{[0, 1, 2, 3, 4, 5, 6].map((col) => <div className="h-9 animate-pulse rounded-lg bg-slate-100" key={col} />)}</div>)}</div>
  </div>;
}

function TriageCard({ title, count, icon: Icon, tone, active, onClick }: {
  title: string; count: number; icon: typeof Boxes; tone: string; active: boolean; onClick: () => void;
}) {
  return <Button className={`triage-card ${active ? "triage-card-active" : ""}`} onClick={onClick} type="button" variant="ghost">
    <span className={`triage-icon ${tone}`}><Icon aria-hidden="true" className="h-[18px] w-[18px]" /></span>
    <span className="min-w-0"><span className="block truncate text-[12px] font-medium text-slate-500">{title}</span><span className="mt-1 block tabular-nums text-[23px] font-semibold leading-none text-slate-900">{count.toLocaleString("en-KE")}</span></span>
  </Button>;
}

export function ShipmentsPage({ session, onSessionChange }: {
  session: Session;
  onSessionChange: (session: Session | null) => void;
}) {
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const [shipments, setShipments] = useState<Shipment[] | null>(null);
  const [clients, setClients] = useState<ImporterClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedShipment, setSelectedShipment] = useState<Shipment | null>(null);
  const [drawerSession, setDrawerSession] = useState(0);
  const [query, setQuery] = useState("");
  const [triage, setTriage] = useState<Triage>("all");
  const [period, setPeriod] = useState<Period>("all");
  const [clientFilter, setClientFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [exporting, setExporting] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);

  function selectTriage(next: Triage) {
    setTriage(next);
    setPage(1);
  }

  function toggleSidebar() {
    setSidebarCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsed(next);
      return next;
    });
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    Promise.all([getShipments(controller.signal), getImporterClients(controller.signal).catch(() => [])])
      .then(([nextShipments, nextClients]) => { setShipments(nextShipments); setClients(nextClients); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Could not load shipments.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reloadVersion]);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  const refresh = useCallback(() => setReloadVersion((version) => version + 1), []);
  const activeShipments = useMemo(() => (shipments ?? []).filter((shipment) => shipment.clearance_stage !== "gate_out"), [shipments]);
  const states = useMemo(() => new Map(activeShipments.map((shipment) => [shipment.id, getShipmentState(shipment)])), [activeShipments]);
  const summary = useMemo(() => ({
    active: activeShipments.length,
    missing: [...states.values()].filter((state) => state.missing).length,
    mismatches: [...states.values()].filter((state) => state.mismatchCount > 0).length,
    demurrage: [...states.values()].filter((state) => state.demurrageRisk).length,
    exceptions: [...states.values()].filter((state) => state.exception).length,
    ready: [...states.values()].filter((state) => state.ready).length,
  }), [activeShipments, states]);

  const filtered = useMemo(() => {
    const today = new Date();
    const start = new Date(today);
    if (period === "week") start.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    if (period === "month") start.setDate(1);
    return activeShipments.filter((shipment) => {
      const state = states.get(shipment.id)!;
      if (!matchSearch(shipment, query.trim())) return false;
      if (period !== "all" && new Date(shipment.created_at) < start) return false;
      if (clientFilter !== "all" && String(shipment.importer_client ?? "none") !== clientFilter) return false;
      if (triage === "missing" && !state.missing) return false;
      if (triage === "mismatches" && !state.mismatchCount) return false;
      if (triage === "demurrage" && !state.demurrageRisk) return false;
      if (triage === "ready" && !state.ready) return false;
      return true;
    });
  }, [activeShipments, clientFilter, period, query, states, triage]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize);
  const showingStart = filtered.length ? (page - 1) * pageSize + 1 : 0;
  const showingEnd = Math.min(page * pageSize, filtered.length);

  function openNewShipment() { setSelectedShipment(null); setDrawerSession((value) => value + 1); setDrawerOpen(true); }
  function openUpload(shipment: Shipment) { setSelectedShipment(shipment); setDrawerSession((value) => value + 1); setDrawerOpen(true); }

  async function changeWorkspace(value: string) {
    try { onSessionChange(await activateWorkspace(Number(value))); refresh(); }
    catch (error) { setLoadError(error instanceof Error ? error.message : "Could not switch workspace."); }
  }

  async function logout() {
    try { await signOut(); onSessionChange(null); navigate("/login", { replace: true }); }
    catch (error) { setLoadError(error instanceof Error ? error.message : "Could not sign out."); }
  }

  async function exportRows() {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (period !== "all") params.set("period", period);
      if (triage !== "all") params.set("triage", triage);
      const blob = await exportShipmentsCsv(params);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "metis-shipments.csv";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Could not export shipments."); }
    finally { setExporting(false); }
  }

  return <div className="min-h-screen bg-[#F4F6FA] text-slate-900">
    <aside className={`app-sidebar ${sidebarCollapsed ? "app-sidebar-collapsed" : ""}`}>
      <nav aria-label="Quick navigation" className="sidebar-rail">
        <Link aria-label="METIS Control Tower" className="rail-brand" title="METIS Control Tower" to="/shipments"><span aria-hidden="true">M</span></Link>
        <span className="rail-rule" />
        <Button aria-label="Quick search" className="rail-button" onClick={() => searchRef.current?.focus()} title="Quick search" type="button" variant="ghost"><Search aria-hidden="true" /></Button>
        <Button aria-label={`Unresolved exceptions: ${summary.exceptions}`} className={`rail-button ${triage === "missing" ? "rail-button-active" : ""}`} onClick={() => selectTriage("missing")} title={`Unresolved exceptions: ${summary.exceptions}`} type="button" variant="ghost"><Bell aria-hidden="true" />{summary.exceptions > 0 && <span className="rail-badge">{summary.exceptions}</span>}</Button>
        <span className="rail-rule" />
        <Button aria-label="Control Tower" className={`rail-button ${triage === "all" ? "rail-button-active" : ""}`} onClick={() => selectTriage("all")} title="Control Tower" type="button" variant="ghost"><LayoutDashboard aria-hidden="true" /></Button>
        <Button aria-label={`Missing paperwork: ${summary.missing}`} className={`rail-button ${triage === "missing" ? "rail-button-active" : ""}`} onClick={() => selectTriage("missing")} title={`Missing paperwork: ${summary.missing}`} type="button" variant="ghost"><FileWarning aria-hidden="true" /></Button>
        <Button aria-label={`Document mismatches: ${summary.mismatches}`} className={`rail-button ${triage === "mismatches" ? "rail-button-active" : ""}`} onClick={() => selectTriage("mismatches")} title={`Document mismatches: ${summary.mismatches}`} type="button" variant="ghost"><AlertTriangle aria-hidden="true" /></Button>
        <Button aria-label={`Demurrage risk: ${summary.demurrage}`} className={`rail-button ${triage === "demurrage" ? "rail-button-active" : ""}`} onClick={() => selectTriage("demurrage")} title={`Demurrage risk: ${summary.demurrage}`} type="button" variant="ghost"><CalendarClock aria-hidden="true" /></Button>
        <Button aria-label={`Ready to lodge: ${summary.ready}`} className={`rail-button ${triage === "ready" ? "rail-button-active" : ""}`} onClick={() => selectTriage("ready")} title={`Ready to lodge: ${summary.ready}`} type="button" variant="ghost"><CheckCircle2 aria-hidden="true" /></Button>
        <div className="rail-spacer" />
        <Button aria-label="Upload shipment packet" className="rail-button rail-upload" onClick={openNewShipment} title="Upload shipment packet" type="button" variant="ghost"><FilePlus2 aria-hidden="true" /></Button>
        <Button aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"} className="rail-button" onClick={toggleSidebar} title={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"} type="button" variant="ghost">{sidebarCollapsed ? <ChevronsRight aria-hidden="true" /> : <ChevronsLeft aria-hidden="true" />}</Button>
      </nav>
      {!sidebarCollapsed && <section aria-label="METIS navigation" className="sidebar-panel">
        <header className="sidebar-panel-header"><Link aria-label="METIS Control Tower" className="sidebar-brand" to="/shipments"><img alt="METIS" className="h-9 w-auto object-contain" src="/metis-logo.png" /></Link><Button aria-label="Collapse navigation" className="panel-collapse" onClick={toggleSidebar} size="icon" title="Collapse navigation" type="button" variant="ghost"><ChevronsLeft aria-hidden="true" className="h-4 w-4" /></Button></header>
        <Button className="sidebar-utility" onClick={() => searchRef.current?.focus()} type="button" variant="ghost"><Search aria-hidden="true" className="h-4 w-4" /><span className="flex-1 text-left">Quick search</span><kbd>Ctrl K</kbd></Button>
        <Button className="sidebar-utility" onClick={() => selectTriage("missing")} type="button" variant="ghost"><Bell aria-hidden="true" className="h-4 w-4" /><span className="flex-1 text-left">Unresolved exceptions</span><span className="sidebar-count">{summary.exceptions}</span></Button>
        <div className="sidebar-overline">OPERATIONS</div>
        <nav aria-label="Shipment views" className="sidebar-menu">
          <Button aria-current={triage === "all" ? "page" : undefined} className={`sidebar-link ${triage === "all" ? "sidebar-link-active" : ""}`} onClick={() => selectTriage("all")} type="button" variant="ghost"><LayoutDashboard aria-hidden="true" className="h-[18px] w-[18px]" />Control Tower<span>{summary.active}</span></Button>
          <Button aria-current={triage === "missing" ? "page" : undefined} className={`sidebar-link ${triage === "missing" ? "sidebar-link-active" : ""}`} onClick={() => selectTriage("missing")} type="button" variant="ghost"><FileWarning aria-hidden="true" className="h-[18px] w-[18px]" />Missing Paperwork<span>{summary.missing}</span></Button>
          <Button aria-current={triage === "mismatches" ? "page" : undefined} className={`sidebar-link ${triage === "mismatches" ? "sidebar-link-active" : ""}`} onClick={() => selectTriage("mismatches")} type="button" variant="ghost"><AlertTriangle aria-hidden="true" className="h-[18px] w-[18px]" />Document Mismatches<span>{summary.mismatches}</span></Button>
          <Button aria-current={triage === "demurrage" ? "page" : undefined} className={`sidebar-link ${triage === "demurrage" ? "sidebar-link-active" : ""}`} onClick={() => selectTriage("demurrage")} type="button" variant="ghost"><CalendarClock aria-hidden="true" className="h-[18px] w-[18px]" />Demurrage Risk<span>{summary.demurrage}</span></Button>
          <Button aria-current={triage === "ready" ? "page" : undefined} className={`sidebar-link ${triage === "ready" ? "sidebar-link-active" : ""}`} onClick={() => selectTriage("ready")} type="button" variant="ghost"><CheckCircle2 aria-hidden="true" className="h-[18px] w-[18px]" />Ready to Lodge<span>{summary.ready}</span></Button>
        </nav>
        <div className="sidebar-panel-spacer" />
        <section className="sidebar-quick-action"><div className="sidebar-action-heading"><span className="sidebar-action-icon"><FilePlus2 aria-hidden="true" className="h-[17px] w-[17px]" /></span><div><p className="text-[11px] text-blue-100/75">SHIPMENT WORKFLOW</p><h2 className="text-sm font-semibold">Upload packet</h2></div></div><p className="mt-3 text-xs leading-5 text-blue-100/80">Create a shipment and add its source documents.</p><Button className="mt-4 w-full justify-center border border-white/15 bg-white text-[#1E2E68] hover:bg-blue-50" onClick={openNewShipment}><span className="text-lg leading-none">+</span> New Shipment Packet</Button></section>
        <footer className="sidebar-user"><span className="sidebar-avatar">{session.user?.username.slice(0, 1).toUpperCase()}</span><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{session.user?.username}</span><span className="block truncate text-[11px] text-blue-100/70">{session.active_workspace?.name ?? "Personal workspace"}</span></span><Button aria-label="Sign out" className="text-white hover:bg-white/10" onClick={logout} size="icon" title="Sign out" type="button" variant="ghost"><LogOut aria-hidden="true" className="h-4 w-4" /></Button></footer>
      </section>}
    </aside>

    <div className={`app-main-content ${sidebarCollapsed ? "app-main-content-collapsed" : ""}`}>
      <header className="app-topbar">
        <div className="global-search-wrap"><Search aria-hidden="true" className="h-4 w-4 text-slate-400" /><Input aria-label="Search shipments" className="global-search-input" onChange={(event) => { setQuery(event.currentTarget.value); setPage(1); }} placeholder="Search Shipment Ref, B/L #, Invoice #, or Container #" ref={searchRef} type="search" value={query} /><kbd className="shortcut-badge">Ctrl K</kbd></div>
        <div className="topbar-actions">
          <Select onValueChange={(value) => setPeriod(value as Period)} value={period}><SelectTrigger aria-label="Date period" className="period-trigger"><CalendarClock aria-hidden="true" className="h-4 w-4 text-slate-500" /><span>{period === "all" ? "All dates" : period === "week" ? "This week" : "This month"}</span></SelectTrigger><SelectContent><SelectItem value="all">All dates</SelectItem><SelectItem value="week">This week</SelectItem><SelectItem value="month">This month</SelectItem></SelectContent></Select>
          <span className="alert-indicator" title={`${summary.exceptions} unresolved shipments`}><Bell aria-hidden="true" className="h-[18px] w-[18px]" />{summary.exceptions > 0 && <span className="alert-count">{summary.exceptions}</span>}</span>
          {session.workspaces.length > 1 ? <Select onValueChange={(value) => void changeWorkspace(value)} value={String(session.active_workspace?.id ?? "")}><SelectTrigger aria-label="Active organization" className="workspace-trigger"><Building2 aria-hidden="true" className="h-4 w-4 text-slate-500" /><span>{session.active_workspace?.name ?? "Select workspace"}</span></SelectTrigger><SelectContent>{session.workspaces.map((workspace) => <SelectItem key={workspace.id} value={String(workspace.id)}>{workspace.name}</SelectItem>)}</SelectContent></Select> : <div className="workspace-indicator"><Building2 aria-hidden="true" className="h-4 w-4" /><span>{session.active_workspace?.name ?? "Personal workspace"}</span></div>}
        </div>
      </header>

      <main className="workspace-canvas">
        <div className="page-heading-row">
          <div><p className="eyebrow">OPERATIONS / SHIPMENTS</p><h1 className="page-title">Control Tower</h1><p className="mt-1 text-sm text-slate-500">Shipment paperwork, cross-document checks, and free-day risk.</p></div>
          <div className="flex gap-2"><Button disabled={loading} onClick={refresh} variant="outline"><RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh</Button><Button onClick={openNewShipment}><FilePlus2 aria-hidden="true" className="h-4 w-4" />New Shipment Packet</Button></div>
        </div>

        <section aria-label="Shipment triage filters" className="triage-grid">
          <TriageCard active={triage === "all"} count={summary.active} icon={Boxes} onClick={() => { setTriage("all"); setPage(1); }} title="Active Shipments" tone="tone-blue" />
          <TriageCard active={triage === "missing"} count={summary.missing} icon={FileWarning} onClick={() => { setTriage("missing"); setPage(1); }} title="Missing Paperwork" tone="tone-amber" />
          <TriageCard active={triage === "mismatches"} count={summary.mismatches} icon={AlertTriangle} onClick={() => { setTriage("mismatches"); setPage(1); }} title="Document Mismatches" tone="tone-red" />
          <TriageCard active={triage === "demurrage"} count={summary.demurrage} icon={CalendarClock} onClick={() => { setTriage("demurrage"); setPage(1); }} title="Demurrage Risk (< 48h)" tone="tone-indigo" />
        </section>

        {loadError && <div className="error-banner mb-4 flex items-center justify-between" role="alert"><span>{loadError}</span><Button onClick={refresh} size="small" variant="outline">Retry</Button></div>}
        <section aria-labelledby="active-shipments-heading" className="workspace-panel">
          <div className="table-card-heading"><div><h2 id="active-shipments-heading">Active Shipments</h2><p>{filtered.length.toLocaleString("en-KE")} shipments match the current filters</p></div><div className="table-card-actions"><Button className={triage === "ready" ? "bg-green-50 text-green-800" : "text-slate-600"} onClick={() => { setTriage(triage === "ready" ? "all" : "ready"); setPage(1); }} size="small" variant="ghost"><CheckCircle2 aria-hidden="true" className="h-4 w-4" />Ready to Lodge <span className="tabular-nums">{summary.ready}</span></Button><Select onValueChange={(value) => { setClientFilter(value); setPage(1); }} value={clientFilter}><SelectTrigger aria-label="Filter by client" className="client-trigger"><Building2 aria-hidden="true" className="h-4 w-4 text-slate-500" /><span>{clientFilter === "all" ? "All clients" : clients.find((item) => String(item.id) === clientFilter)?.name ?? "All clients"}</span></SelectTrigger><SelectContent><SelectItem value="all">All clients</SelectItem>{clients.map((client) => <SelectItem key={client.id} value={String(client.id)}>{client.name}</SelectItem>)}</SelectContent></Select><Button disabled={exporting} onClick={() => void exportRows()} variant="outline"><ArrowDownToLine aria-hidden="true" className="h-4 w-4" />{exporting ? "Exporting…" : "Export CSV"}</Button></div></div>

          {loading && shipments === null ? <LoadingTable /> : shipments !== null && visible.length === 0 ? <div className="empty-state"><div className="empty-state-icon"><CircleHelp aria-hidden="true" className="h-5 w-5" /></div><h3 className="mt-4 text-base font-semibold">{shipments.length ? "No shipments match these filters" : "No shipments uploaded yet"}</h3><p className="mt-1 max-w-sm text-sm text-slate-500">{shipments.length ? "Clear or change a filter to see matching records." : "Create a shipment record and attach its first PDF document."}</p>{shipments.length === 0 && <Button className="mt-5" onClick={openNewShipment}><FilePlus2 aria-hidden="true" className="h-4 w-4" />Create shipment packet</Button>}</div> : shipments !== null ? <div className="table-scroll"><Table aria-label="Active shipments" className="shipment-table"><TableHeader><TableRow><TableHead>Shipment ID</TableHead><TableHead>Importer / Client</TableHead><TableHead>B/L or AWB #</TableHead><TableHead>Route (POL → POD)</TableHead><TableHead>Clearance Stage</TableHead><TableHead>Free Days / ATA</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader><TableBody>{visible.map((shipment) => {
            const state = states.get(shipment.id)!;
            const stageClass = shipment.clearance_stage === "verified" ? "semantic-ready" : ["entry_lodged", "duties_paid", "customs_release"].includes(shipment.clearance_stage) ? "semantic-transit" : state.mismatchCount ? "semantic-critical" : state.missing ? "semantic-warning" : "semantic-neutral";
            return <TableRow key={shipment.id}>
              <TableCell><Link className="shipment-id" to={`/shipments/${shipment.id}/verify`}>{shipment.reference}<ArrowRight aria-hidden="true" className="h-3.5 w-3.5" /></Link><span className="mt-1 block text-[11px] text-slate-400">ID <span className="tabular-nums">{shipment.id}</span></span></TableCell>
              <TableCell><div className="max-w-[190px] truncate font-medium text-slate-800">{clients.find((client) => client.id === shipment.importer_client)?.name ?? shipment.importer_name}</div><span className="text-[11px] text-slate-400">{shipment.transport_mode ? shipment.transport_mode.toUpperCase() : "Transport not set"}</span></TableCell>
              <TableCell><span className="data-mono">{shipment.bill_or_awb_number || "—"}</span></TableCell>
              <TableCell><span className="data-mono">{shipment.port_of_loading || "—"}</span><span className="mx-2 text-slate-300">→</span><span className="data-mono">{shipment.port_of_discharge || "—"}</span></TableCell>
              <TableCell><span className={`semantic-pill ${stageClass}`}>{stageLabels[shipment.clearance_stage] ?? shipment.clearance_stage}</span></TableCell>
              <TableCell>{state.freeDaysRemaining === null ? <span className="text-xs text-slate-400">{shipment.ata_date ? `ATA ${shipment.ata_date}` : "ATA not set"}</span> : <><span className={`block tabular-nums text-sm font-semibold ${state.daysOverdue ? "text-red-700" : state.demurrageRisk ? "text-amber-700" : "text-slate-800"}`}>{state.daysOverdue ? `${state.daysOverdue} days overdue` : `${state.freeDaysRemaining} days left`}</span><span className="text-[11px] text-slate-400">ATA {shipment.ata_date}</span></>}</TableCell>
              <TableCell><div className="flex justify-end gap-1"><Button className="h-8 px-2.5 text-xs" onClick={() => navigate(`/shipments/${shipment.id}/verify`)} size="small" variant="ghost">Verify Docs</Button><Button aria-label={`Upload document to ${shipment.reference}`} onClick={() => openUpload(shipment)} size="small" variant="outline"><FilePlus2 aria-hidden="true" className="h-3.5 w-3.5" />Upload</Button></div></TableCell>
            </TableRow>;
          })}</TableBody></Table></div> : null}

          {shipments !== null && filtered.length > 0 && <footer className="table-footer"><span>Showing <strong className="tabular-nums">{showingStart}</strong> to <strong className="tabular-nums">{showingEnd}</strong> of <strong className="tabular-nums">{filtered.length}</strong> entries</span><div className="flex items-center gap-3"><label className="flex items-center gap-2 text-xs text-slate-500">Rows per page<Select onValueChange={(value) => { setPageSize(Number(value)); setPage(1); }} value={String(pageSize)}><SelectTrigger aria-label="Rows per page" className="rows-trigger">{pageSize}</SelectTrigger><SelectContent>{[10, 25, 50].map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent></Select></label><div className="flex items-center gap-1"><Button aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((value) => value - 1)} size="icon" variant="outline"><ChevronLeft aria-hidden="true" className="h-4 w-4" /></Button><span className="min-w-16 text-center text-xs tabular-nums text-slate-500">Page {page} / {pageCount}</span><Button aria-label="Next page" disabled={page >= pageCount} onClick={() => setPage((value) => value + 1)} size="icon" variant="outline"><ChevronRight aria-hidden="true" className="h-4 w-4" /></Button></div></div></footer>}
        </section>
        <p className="mt-4 text-xs text-slate-400"><CheckCircle2 aria-hidden="true" className="mr-1 inline h-3.5 w-3.5" />Counts and shipment values come from the authenticated workspace API.</p>
      </main>
    </div>
    <ShipmentPacketSheet key={`${drawerSession}-${selectedShipment?.id ?? "new-shipment"}`} onOpenChange={setDrawerOpen} onShipmentCreated={refresh} onUploadCompleted={() => { setDrawerOpen(false); refresh(); }} open={drawerOpen} shipment={selectedShipment} />
  </div>;
}
