import {
  Building2,
  Calculator,
  Check,
  ChevronsRight,
  ChevronsUpDown,
  CreditCard,
  FileStack,
  Inbox,
  ListOrdered,
  Loader2,
  LogOut,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { cn } from "../../lib/utils";
import { planLabel, useClientFilter, useWorkspace } from "../../lib/workspace-store";
import type { ImporterClient, Session } from "../../lib/types";
import { exceptionCount, useTriageSummary } from "../../lib/summary-store";
import { useInbox } from "../../lib/inbox-store";
import { overdueCount, useQueue } from "../../lib/queue-store";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Dialog, DialogContent } from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "../ui/sidebar";
import { NewClientDialog } from "../../features/clients/new-client-dialog";
import { AccountMenu } from "./account-menu";

const OPERATIONAL_NAV = [
  { key: "inbox", label: "Inbox", icon: Inbox, href: "/inbox" },
  { key: "control-tower", label: "Control Tower", icon: FileStack, href: "/shipments" },
  { key: "queue", label: "Queue", icon: ListOrdered, href: "/queue" },
  { key: "simulator", label: "Cost Simulator", icon: Calculator, href: "/simulator" },
  { key: "billing", label: "Billing & Usage", icon: CreditCard, href: "/billing" },
] as const;

const WORKSPACE_NAV = [
  { key: "clients", label: "Importer Clients", icon: Building2, href: "/clients" },
  { key: "settings", label: "Settings", icon: Settings, href: "/settings" },
] as const;

function isActivePath(pathname: string, href: string): boolean {
  if (href === "/shipments") {
    return pathname === "/shipments" || pathname.startsWith("/shipments/");
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

function ClientFilterDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { clients, clientsLoading, clientsError, refreshClients } = useWorkspace();
  const { clientFilter, setClientFilter } = useClientFilter();

  function choose(client: ImporterClient | null) {
    setClientFilter(client);
    onOpenChange(false);
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="w-[min(96vw,460px)]"
        description="Scope the register, the triage counts, and exports to one importer."
        title="Filter by importer client"
      >
        <div className="px-2 pb-3 pt-2">
          {clientsLoading ? (
            <div className="flex items-center gap-2 px-2 py-6 text-[13px] text-stone-500" role="status">
              <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
              Loading importer clients…
            </div>
          ) : clientsError ? (
            <Alert
              action={
                <Button onClick={refreshClients} size="xs" variant="outline">
                  Retry Request
                </Button>
              }
              title="Importer clients unavailable"
              tone="error"
            >
              {clientsError}
            </Alert>
          ) : (
            <Command>
              <div className="flex items-center gap-1.5 rounded-md border border-stone-200 bg-stone-50 px-2 focus-within:bg-white">
                <Search aria-hidden="true" className="size-3.5 shrink-0 text-stone-400" />
                <CommandInput placeholder="Search importer clients" />
              </div>
              <CommandList className="mt-1 max-h-72">
                <CommandEmpty>No importer client matches that name.</CommandEmpty>
                <CommandGroup heading="Scope">
                  <CommandItem onSelect={() => choose(null)} value="all-clients">
                    <span className="flex-1">All importer clients</span>
                    {clientFilter === null ? <Check aria-hidden="true" className="size-3.5" /> : null}
                  </CommandItem>
                </CommandGroup>
                <CommandGroup heading={`${clients.length} client${clients.length === 1 ? "" : "s"}`}>
                  {clients.map((client) => (
                    <CommandItem
                      key={client.id}
                      onSelect={() => choose(client)}
                      value={`${client.name} ${client.id}`}
                    >
                      <span className="flex-1 truncate">{client.name}</span>
                      <span className="font-mono text-[10px] tabular-nums text-stone-400">
                        #{client.id}
                      </span>
                      {clientFilter?.id === client.id ? (
                        <Check aria-hidden="true" className="size-3.5" />
                      ) : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface AppSidebarProps {
  session: Session;
  activePath: string;
  signingOut: boolean;
  onSignOut: () => void;
  onSwitchWorkspace: (id: number) => void;
}

/** White institutional rail: workspace switcher, two nav groups, collapse toggle. */
export function AppSidebar({
  session,
  activePath,
  signingOut,
  onSignOut,
  onSwitchWorkspace,
}: AppSidebarProps) {
  const { open, toggleSidebar, setOpenMobile } = useSidebar();
  const { me, meLoading } = useWorkspace();
  const { clientFilter, setClientFilter } = useClientFilter();
  const { counts } = useTriageSummary();
  const { counts: inboxCounts } = useInbox();
  const { summary: queueSummary } = useQueue();
  const [filterOpen, setFilterOpen] = useState(false);
  const [newClientOpen, setNewClientOpen] = useState(false);
  const exceptions = exceptionCount(counts);
  const inboxWaiting = inboxCounts.waiting;
  const queueOverdue = overdueCount(queueSummary);
  const workspaceName = session.active_workspace?.name ?? "No workspace";
  const username = session.user?.username ?? "Signed out";

  const switcher = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton
          aria-label="Workspace menu"
          className="h-10 data-[state=open]:bg-stone-100"
          tooltip={`${workspaceName} · ${planLabel(me)}`}
        >
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-md bg-indigo-600 font-mono text-[12px] font-semibold text-white"
          >
            AI
          </span>
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 group-data-[collapsible=icon]:hidden">
            <span className="w-full truncate text-[13px] font-semibold tracking-tight text-stone-900">
              {workspaceName}
            </span>
            <span className="w-full truncate font-mono text-[10px] tabular-nums text-stone-500">
              {meLoading ? "Plan: loading…" : planLabel(me)}
            </span>
          </span>
          <ChevronsUpDown
            aria-hidden="true"
            className="ml-auto size-3.5 shrink-0 text-stone-400 group-data-[collapsible=icon]:hidden"
          />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[260px]">
        <div className="px-2 pb-1.5 pt-1">
          <p className="truncate text-[13px] font-semibold text-stone-900">{workspaceName}</p>
          <p className="truncate font-mono text-[10px] tabular-nums text-stone-500">
            {planLabel(me)}
          </p>
          <p className="mt-1 truncate text-[11px] text-stone-500">
            {username}
            {session.user?.email ? ` · ${session.user.email}` : ""}
          </p>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Importer client</DropdownMenuLabel>
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => setFilterOpen(true)}>
            <Search aria-hidden="true" className="size-3.5 text-stone-400" />
            Filter by importer client…
          </DropdownMenuItem>
          {clientFilter ? (
            <DropdownMenuItem onSelect={() => setClientFilter(null)}>
              <X aria-hidden="true" className="size-3.5 text-stone-400" />
              <span className="min-w-0 flex-1 truncate">Clear “{clientFilter.name}”</span>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => setNewClientOpen(true)}>
            <Plus aria-hidden="true" className="size-3.5 text-stone-400" />
            New importer client
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {session.workspaces.length > 1 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
            <DropdownMenuGroup>
              {session.workspaces.map((workspace) => (
                <DropdownMenuItem
                  disabled={workspace.id === session.active_workspace?.id}
                  key={workspace.id}
                  onSelect={() => onSwitchWorkspace(workspace.id)}
                >
                  <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                  {workspace.id === session.active_workspace?.id ? (
                    <Check aria-hidden="true" className="size-3.5 text-indigo-600" />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-red-700 focus:bg-red-50 focus:text-red-800"
          disabled={signingOut}
          onSelect={onSignOut}
        >
          <LogOut aria-hidden="true" className="size-3.5" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      <Sidebar
        collapsible="icon"
        mobileHeader={
          <div className="flex items-center justify-between border-b border-stone-200 px-3 py-2">
            <span className="text-[13px] font-semibold tracking-tight text-stone-900">
              {workspaceName}
            </span>
            <Button
              aria-label="Close navigation"
              onClick={() => setOpenMobile(false)}
              size="icon-sm"
              variant="ghost"
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        }
      >
        <SidebarHeader>{switcher}</SidebarHeader>

        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Operational</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu aria-label="Workspace navigation">
                {OPERATIONAL_NAV.map((item) => {
                  const active = isActivePath(activePath, item.href);
                  return (
                    <SidebarMenuItem key={item.key}>
                      <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                        <Link aria-current={active ? "page" : undefined} to={item.href}>
                          <item.icon aria-hidden="true" />
                          <span className="truncate group-data-[collapsible=icon]:hidden">
                            {item.label}
                          </span>
                          {item.key === "inbox" && inboxWaiting > 0 ? (
                            <SidebarMenuBadge aria-label={`${inboxWaiting} messages waiting in the inbox`}>
                              {inboxWaiting}
                            </SidebarMenuBadge>
                          ) : null}
                          {item.key === "queue" && queueOverdue > 0 ? (
                            <SidebarMenuBadge aria-label={`${queueOverdue} shipments past free time`}>
                              {queueOverdue}
                            </SidebarMenuBadge>
                          ) : null}
                          {item.key === "control-tower" && exceptions > 0 ? (
                            <SidebarMenuBadge aria-label={`${exceptions} open exceptions`}>
                              {exceptions}
                            </SidebarMenuBadge>
                          ) : null}
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          <SidebarSeparator />

          <SidebarGroup>
            <SidebarGroupLabel>Workspace</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {WORKSPACE_NAV.map((item) => {
                  const active = isActivePath(activePath, item.href);
                  return (
                    <SidebarMenuItem key={item.key}>
                      <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                        <Link aria-current={active ? "page" : undefined} to={item.href}>
                          <item.icon aria-hidden="true" />
                          <span className="truncate group-data-[collapsible=icon]:hidden">
                            {item.label}
                          </span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
                <SidebarMenuItem>
                  <SidebarMenuButton
                    disabled={signingOut}
                    onClick={onSignOut}
                    tone="danger"
                    tooltip="Sign out"
                  >
                    <LogOut aria-hidden="true" />
                    <span className="truncate group-data-[collapsible=icon]:hidden">Sign Out</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter className="border-t border-stone-200 pt-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                aria-expanded={open}
                onClick={toggleSidebar}
                tooltip={open ? "Collapse sidebar" : "Expand sidebar"}
              >
                <ChevronsRight
                  aria-hidden="true"
                  className={cn(
                    "transition-transform duration-200",
                    open && "rotate-180",
                    "group-data-[collapsible=icon]:rotate-0",
                  )}
                />
                <span className="truncate group-data-[collapsible=icon]:hidden">
                  {open ? "Collapse" : "Expand"}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          {/* The profile lives in the rail, so identity, agency and sign-out are
              one press away from wherever the clerk already is. */}
          <AccountMenu
            compact
            onSignOut={onSignOut}
            onSwitchWorkspace={onSwitchWorkspace}
            session={session}
            signingOut={signingOut}
          />
        </SidebarFooter>
      </Sidebar>

      <ClientFilterDialog onOpenChange={setFilterOpen} open={filterOpen} />
      <NewClientDialog onOpenChange={setNewClientOpen} open={newClientOpen} />
    </>
  );
}
