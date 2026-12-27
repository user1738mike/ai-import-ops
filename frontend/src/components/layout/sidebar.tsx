import {
  AlertTriangle,
  Calculator,
  ChevronLeft,
  CircleHelp,
  CreditCard,
  FileStack,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Link } from "react-router-dom";

import { exceptionCount, useTriageSummary } from "../../lib/summary-store";
import type { Session } from "../../lib/types";

export interface NavItem {
  key: string;
  label: string;
  icon: LucideIcon;
  href: string;
  badge?: number;
}

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  session: Session;
  onOpenShortcuts: () => void;
  onOpenAccount: () => void;
  activePath: string;
}

const NAV_ITEMS: NavItem[] = [
  { key: "control-tower", label: "Control Tower", icon: FileStack, href: "/shipments" },
  { key: "simulator", label: "Simulator", icon: Calculator, href: "/simulator" },
  { key: "billing", label: "Billing", icon: CreditCard, href: "/billing" },
];

/**
 * The rail: a 225px panel that folds to 58px, keeping every control reachable
 * as an icon with a tooltip. Collapsed width is persisted by the shell.
 */
export function Sidebar({
  collapsed,
  onToggle,
  session,
  onOpenShortcuts,
  onOpenAccount,
  activePath,
}: SidebarProps) {
  const { counts, loading, error } = useTriageSummary();
  const exceptions = exceptionCount(counts);

  return (
    <motion.aside
      animate={{ width: collapsed ? 58 : 225 }}
      aria-label="Workspace navigation"
      className="sticky top-0 flex h-screen shrink-0 flex-col gap-1 overflow-hidden border-r border-slate-300 bg-white p-2"
      initial={false}
      transition={{ type: "spring", stiffness: 340, damping: 34 }}
    >
      <div className="flex h-9 items-center gap-2 px-1">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-indigo-600 text-[11px] font-bold text-white">
          AI
        </span>
        <AnimatePresence initial={false}>
          {collapsed ? null : (
            <motion.span
              animate={{ opacity: 1, x: 0 }}
              className="truncate text-[13px] font-semibold text-slate-900"
              exit={{ opacity: 0, x: -6 }}
              initial={{ opacity: 0, x: -6 }}
            >
              Import Ops
            </motion.span>
          )}
        </AnimatePresence>
      </div>

      {collapsed ? null : (
        <p className="mt-3 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Workspace
        </p>
      )}

      <nav className="mt-1 flex flex-col gap-0.5">
        {NAV_ITEMS.map((item) => {
          const active =
            item.href === "/shipments"
              ? activePath === "/shipments" || activePath.startsWith("/shipments/")
              : activePath.startsWith(item.href);
          const badge = item.key === "control-tower" ? exceptions : item.badge ?? 0;
          return (
            <Link
              aria-current={active ? "page" : undefined}
              className={[
                "relative flex h-9 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1",
                active
                  ? "bg-indigo-100 text-indigo-800"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
                collapsed ? "justify-center" : "",
              ].join(" ")}
              key={item.key}
              title={collapsed ? item.label : undefined}
              to={item.href}
            >
              <item.icon aria-hidden="true" className="h-4 w-4 shrink-0" />
              <AnimatePresence initial={false}>
                {collapsed ? null : (
                  <motion.span
                    animate={{ opacity: 1 }}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2"
                    exit={{ opacity: 0 }}
                    initial={{ opacity: 0 }}
                  >
                    <span className="truncate">{item.label}</span>
                    {badge > 0 ? (
                      <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-red-800">
                        {badge}
                      </span>
                    ) : null}
                  </motion.span>
                )}
              </AnimatePresence>
              {collapsed && badge > 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-red-500"
                />
              ) : null}
            </Link>
          );
        })}
      </nav>

      <div className="flex-1" />

      {error ? (
        <div
          className="mx-1 mb-1 flex items-center gap-1.5 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-[11px] text-red-800"
          role="alert"
          title={error}
        >
          <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          {collapsed ? null : <span className="truncate">Summary unavailable</span>}
        </div>
      ) : loading ? (
        <div className="mx-1 mb-1 flex items-center gap-1.5 px-2 py-1.5 text-[11px] text-slate-400">
          <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
          {collapsed ? null : <span>Counting exceptions…</span>}
        </div>
      ) : null}

      <div className="flex flex-col gap-0.5 border-t border-slate-200 pt-1">
        <button
          className={[
            "flex h-8 items-center gap-2.5 rounded-md px-2 text-[12px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
            collapsed ? "justify-center" : "",
          ].join(" ")}
          onClick={onOpenShortcuts}
          title={collapsed ? "Keyboard shortcuts" : undefined}
          type="button"
        >
          <CircleHelp aria-hidden="true" className="h-4 w-4 shrink-0" />
          {collapsed ? null : <span>Help & shortcuts</span>}
        </button>
        <button
          className={[
            "flex h-9 items-center gap-2.5 rounded-md px-1.5 text-left transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
            collapsed ? "justify-center" : "",
          ].join(" ")}
          onClick={onOpenAccount}
          title={collapsed ? "Account" : undefined}
          type="button"
        >
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-indigo-600 text-[10px] font-semibold text-white">
            {(session.user?.username ?? "?").slice(0, 2).toUpperCase()}
          </span>
          {collapsed ? null : (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium text-slate-800">
                {session.user?.username ?? "Signed out"}
              </span>
              <span className="block truncate text-[11px] text-slate-500">
                {session.active_workspace?.name ?? "No workspace"}
              </span>
            </span>
          )}
        </button>
        <button
          aria-expanded={!collapsed}
          className={[
            "flex h-8 items-center gap-2.5 rounded-md px-2 text-[12px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
            collapsed ? "justify-center" : "",
          ].join(" ")}
          onClick={onToggle}
          title={collapsed ? "Show sidebar" : "Hide sidebar"}
          type="button"
        >
          <motion.span
            animate={{ rotate: collapsed ? 180 : 0 }}
            className="flex shrink-0"
            transition={{ duration: 0.18 }}
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          </motion.span>
          {collapsed ? null : <span>Hide</span>}
        </button>
      </div>

    </motion.aside>
  );
}
