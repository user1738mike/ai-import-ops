import {
  Building2,
  Calculator,
  Check,
  ChevronsRight,
  CreditCard,
  FileStack,
  Inbox,
  ListOrdered,
  Loader2,
  Search,
  Settings,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { cn } from "../../lib/utils";
import { useClientFilter, useWorkspace } from "../../lib/workspace-store";
import type { ImporterClient, Session } from "../../lib/types";
import { exceptionCount, useTriageSummary } from "../../lib/summary-store";
import { useInbox } from "../../lib/inbox-store";
import { useQueue } from "../../lib/queue-store";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Dialog, DialogContent } from "../ui/dialog";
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
import type { ProfileMenuItem } from "../kokonutui/profile-dropdown";
import { NewClientDialog } from "../../features/clients/new-client-dialog";
import { AccountMenu } from "./account-menu";

const OPERATIONAL_NAV = [
  { key: "inbox", label: "Inbox", icon: Inbox, href: "/inbox" },
  { key: "queue", label: "Exception Queue", icon: ListOrdered, href: "/queue" },
  { key: "control-tower", label: "Control Tower", icon: FileStack, href: "/shipments" },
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

/**
 * White institutional rail: the profile menu (identity, agency, KRA PIN, routes,
 * client scope, sign-out), two nav groups, and the collapse toggle.
 */
export function AppSidebar({
  session,
  activePath,
  signingOut,
  onSignOut,
  onSwitchWorkspace,
}: AppSidebarProps) {
  const { open, isMobile, toggleSidebar, setOpenMobile } = useSidebar();
  const { clientFilter, setClientFilter } = useClientFilter();
  const { counts } = useTriageSummary();
  const { counts: inboxCounts } = useInbox();
  const { openCount } = useQueue();
  const [filterOpen, setFilterOpen] = useState(false);
  const [newClientOpen, setNewClientOpen] = useState(false);
  const exceptions = exceptionCount(counts);
  const inboxWaiting = inboxCounts.waiting;
  const openExceptions = openCount;
  const workspaceName = session.active_workspace?.name ?? "No workspace";

  const navigate = useNavigate();

  // The menu's own hint for Settings is ⌘, — so it has to work. Cmd on macOS,
  // Ctrl elsewhere; a modified comma belongs to nobody else in this app.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        navigate("/settings");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  // The rail's rows that only make sense here: the client scope lives in this
  // component's dialogs, so the menu opens them rather than linking elsewhere.
  const extraItems = useMemo<ProfileMenuItem[]>(() => {
    const rows: ProfileMenuItem[] = [
      {
        label: "Filter by importer client",
        icon: <Search aria-hidden="true" className="size-4" />,
        onSelect: () => setFilterOpen(true),
      },
    ];
    if (clientFilter) {
      rows.push({
        label: `Clear “${clientFilter.name}”`,
        icon: <X aria-hidden="true" className="size-4" />,
        onSelect: () => setClientFilter(null),
      });
    }
    return rows;
  }, [clientFilter, setClientFilter]);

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
        <SidebarHeader>
          {/* Identity, agency, KRA PIN, routes and sign-out: the rail's one menu.
              It is the avatar alone at 58px wide and the full card when open. */}
          <AccountMenu
            // The phone sheet is always full width, whatever the desktop rail is
            // doing, so it never gets the avatar-only trigger.
            collapsed={!open && !isMobile}
            extraItems={extraItems}
            onAddAccount={() => setNewClientOpen(true)}
            onSignOut={onSignOut}
            onSwitchWorkspace={onSwitchWorkspace}
            session={session}
            signingOut={signingOut}
          />
        </SidebarHeader>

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
                          <span className="min-w-0 truncate group-data-[collapsible=icon]:hidden">
                            {item.label}
                          </span>
                          {item.key === "inbox" && inboxWaiting > 0 ? (
                            <SidebarMenuBadge aria-label={`${inboxWaiting} messages waiting in the inbox`}>
                              {inboxWaiting}
                            </SidebarMenuBadge>
                          ) : null}
                          {item.key === "queue" && openExceptions > 0 ? (
                            <SidebarMenuBadge aria-label={`${openExceptions} open exceptions`}>
                              {openExceptions}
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
                          <span className="min-w-0 truncate group-data-[collapsible=icon]:hidden">
                            {item.label}
                          </span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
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
                <span className="min-w-0 truncate group-data-[collapsible=icon]:hidden">
                  {open ? "Collapse" : "Expand"}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>

      <ClientFilterDialog onOpenChange={setFilterOpen} open={filterOpen} />
      <NewClientDialog onOpenChange={setNewClientOpen} open={newClientOpen} />
    </>
  );
}
