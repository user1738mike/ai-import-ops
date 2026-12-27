import type { LucideIcon } from "lucide-react";
import type { PropsWithChildren } from "react";

import { Button } from "./button";

export function Sidebar({ children, collapsed, mobileOpen }: PropsWithChildren<{
  collapsed: boolean;
  mobileOpen: boolean;
}>) {
  return <div aria-label="Application navigation" className={`app-sidebar ${collapsed ? "app-sidebar-collapsed" : ""} ${mobileOpen ? "app-sidebar-mobile-open" : ""}`} role="complementary">{children}</div>;
}

export function SidebarContent({ children }: PropsWithChildren) {
  return <div className="sidebar-panel">{children}</div>;
}

export function SidebarGroup({ children }: PropsWithChildren) {
  return <section className="sidebar-group">{children}</section>;
}

export function SidebarGroupLabel({ children, collapsed }: PropsWithChildren<{ collapsed: boolean }>) {
  return <h2 className="sidebar-group-label" data-collapsed={collapsed ? "true" : "false"}>{children}</h2>;
}

export function SidebarMenu({ children }: PropsWithChildren) {
  return <nav aria-label="Navigation group" className="sidebar-options">{children}</nav>;
}

export function SidebarMenuButton({ icon: Icon, label, badge, active, collapsed, onClick, destructive = false }: {
  icon: LucideIcon;
  label: string;
  badge?: number;
  active?: boolean;
  collapsed: boolean;
  onClick: () => void;
  destructive?: boolean;
}) {
  return <Button aria-current={active ? "page" : undefined} aria-label={destructive ? label : `Filter by ${label.toLocaleLowerCase("en-KE")}${badge !== undefined ? ` (${badge})` : ""}`} className={`sidebar-option ${active ? "sidebar-option-active" : ""} ${collapsed ? "sidebar-option-collapsed" : ""} ${destructive ? "sidebar-option-destructive" : ""}`} onClick={onClick} title={collapsed ? label : undefined} type="button" variant="ghost">
    <span className="sidebar-option-icon"><Icon aria-hidden="true" className="h-[18px] w-[18px]" /></span>
    <span className="sidebar-option-title">{label}</span>{badge !== undefined && badge > 0 && <span className="sidebar-option-count">{badge.toLocaleString("en-KE")}</span>}
  </Button>;
}

export function SidebarFooter({ children }: PropsWithChildren) {
  return <div className="sidebar-footer">{children}</div>;
}
