import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Slot } from "@radix-ui/react-slot";
import { PanelLeft } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";

import { useIsMobile } from "../../hooks/use-mobile";
import { readSidebarCollapsed, writeSidebarCollapsed } from "../../lib/sidebar-state";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { TooltipContent } from "./tooltip";

const SIDEBAR_COOKIE_NAME = "sidebar:state";

type SidebarCollapsible = "offcanvas" | "icon" | "none";

interface SidebarContextValue {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: (open: boolean) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  isMobile: boolean;
  toggleSidebar: () => void;
  collapsible: SidebarCollapsible;
}

const SidebarContext = createContext<SidebarContextValue | null>(null);

export function useSidebar(): SidebarContextValue {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used inside a SidebarProvider.");
  }
  return context;
}

interface SidebarProviderProps {
  children: ReactNode;
  /** Desktop rail width when expanded. Collapsed is always 3rem. */
  width?: string;
  defaultCollapsed?: boolean;
  className?: string;
}

export function SidebarProvider({
  children,
  width = "225px",
  defaultCollapsed,
  className,
}: SidebarProviderProps) {
  const isMobile = useIsMobile();
  const [open, setOpenState] = useState(() => {
    if (defaultCollapsed !== undefined) return !defaultCollapsed;
    return !readSidebarCollapsed();
  });
  const [openMobile, setOpenMobile] = useState(false);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    writeSidebarCollapsed(!next);
  }, []);

  const toggleSidebar = useCallback(() => {
    if (isMobile) {
      setOpenMobile((current) => !current);
      return;
    }
    setOpenState((current) => {
      writeSidebarCollapsed(current);
      return !current;
    });
  }, [isMobile]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "b" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggleSidebar();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  const state: "expanded" | "collapsed" = open ? "expanded" : "collapsed";

  const value = useMemo<SidebarContextValue>(
    () => ({
      state,
      open,
      setOpen,
      openMobile,
      setOpenMobile,
      isMobile,
      toggleSidebar,
      collapsible: "icon",
    }),
    [state, open, setOpen, openMobile, isMobile, toggleSidebar],
  );

  return (
    <SidebarContext.Provider value={value}>
      <TooltipPrimitive.Provider delayDuration={200}>
        <div
          className={cn("flex h-svh w-full bg-stone-50", className)}
          data-sidebar-state={state}
          style={
            {
              "--sidebar-width": width,
              "--sidebar-width-icon": "3rem",
            } as CSSProperties
          }
        >
          {children}
        </div>
      </TooltipPrimitive.Provider>
    </SidebarContext.Provider>
  );
}

interface SidebarProps extends ComponentProps<"div"> {
  side?: "left" | "right";
  collapsible?: SidebarCollapsible;
  mobileHeader?: ReactNode;
}

/**
 * The rail. `collapsible="icon"` on desktop keeps a 48px strip of icons with
 * tooltips; `collapsible="offcanvas"` on mobile slides the full rail over the
 * canvas. Open/collapsed state lives in localStorage, never in the URL.
 */
export function Sidebar({
  side = "left",
  collapsible = "icon",
  className,
  children,
  mobileHeader,
  ...props
}: SidebarProps) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();

  if (collapsible === "none") {
    return (
      <div
        className={cn(
          "flex h-full w-[var(--sidebar-width)] flex-col overflow-hidden border-r border-stone-200 bg-white",
          className,
        )}
        data-sidebar="sidebar"
        {...props}
      >
        {children}
      </div>
    );
  }

  if (isMobile) {
    return (
      <DialogPrimitive.Root onOpenChange={setOpenMobile} open={openMobile}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-stone-900/30 backdrop-blur-[1px]" />
          <DialogPrimitive.Content
            aria-label="Workspace navigation"
            className={cn(
              "fixed inset-y-0 z-50 flex h-full w-[var(--sidebar-width)] flex-col border-r border-stone-200 bg-white shadow-[0_10px_40px_rgba(28,25,23,0.12)] outline-none",
              side === "left" ? "left-0" : "right-0",
            )}
          >
            <DialogPrimitive.Title className="sr-only">Workspace navigation</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Primary navigation, workspace switcher, and importer client filter.
            </DialogPrimitive.Description>
            {mobileHeader}
            <div className="flex h-full min-h-0 w-full flex-col">{children}</div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    );
  }

  return (
    <div
      className="group peer sticky top-0 hidden h-svh text-stone-800 md:block"
      data-collapsible={state === "collapsed" ? collapsible : ""}
      data-side={side}
      data-state={state}
      style={{ "--sidebar-gap": "var(--sidebar-width)" } as CSSProperties}
    >
      {/* Reserves the rail's width in the flex row; the rail itself is fixed. */}
      <div
        aria-hidden="true"
        className={cn(
          "h-svh w-[var(--sidebar-width)] transition-[width] duration-200 ease-linear",
          state === "collapsed" && collapsible === "icon" && "w-[var(--sidebar-width-icon)]",
        )}
      />
      <div
        className={cn(
          "fixed inset-y-0 z-20 hidden h-svh w-[var(--sidebar-width)] transition-[width] duration-200 ease-linear group-data-[collapsible=icon]:w-[var(--sidebar-width-icon)] md:flex",
          side === "left" ? "left-0" : "right-0",
        )}
      >
        <div
          className={cn(
            "flex h-full w-full flex-col overflow-hidden border-r border-stone-200 bg-white",
            className,
          )}
          data-sidebar="sidebar"
          {...props}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function SidebarInset({ className, ...props }: ComponentProps<"main">) {
  return (
    <main
      className={cn("relative flex h-svh min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-stone-50", className)}
      {...props}
    />
  );
}

export function SidebarTrigger({
  className,
  onClick,
  ...props
}: ComponentProps<typeof Button>) {
  const { toggleSidebar } = useSidebar();
  return (
    <Button
      aria-label={props["aria-label"] ?? "Toggle sidebar"}
      className={cn("text-stone-500", className)}
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      size="icon-sm"
      variant="ghost"
      {...props}
    >
      <PanelLeft aria-hidden="true" />
      <span className="sr-only">Toggle sidebar</span>
    </Button>
  );
}

export function SidebarHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex shrink-0 flex-col gap-2 p-2 group-data-[collapsible=icon]:items-center", className)}
      data-sidebar="header"
      {...props}
    />
  );
}

export function SidebarFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex shrink-0 flex-col gap-1 p-2 group-data-[collapsible=icon]:items-center", className)}
      data-sidebar="footer"
      {...props}
    />
  );
}

export function SidebarContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden py-1",
        className,
      )}
      data-sidebar="content"
      {...props}
    />
  );
}

export function SidebarGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex w-full min-w-0 flex-col gap-1 px-2", className)}
      data-sidebar="group"
      {...props}
    />
  );
}

export function SidebarGroupLabel({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex h-6 shrink-0 items-center px-2 text-[10px] font-semibold uppercase tracking-wider text-stone-400 group-data-[collapsible=icon]:hidden",
        className,
      )}
      data-sidebar="group-label"
      {...props}
    />
  );
}

export function SidebarGroupContent({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("w-full text-[13px]", className)} {...props} />;
}

export function SidebarMenu({ className, ...props }: ComponentProps<"ul">) {
  return (
    <ul
      className={cn("flex w-full min-w-0 flex-col gap-0.5", className)}
      data-sidebar="menu"
      {...props}
    />
  );
}

export function SidebarMenuItem({ className, ...props }: ComponentProps<"li">) {
  return (
    <li className={cn("group/menu-item relative", className)} data-sidebar="menu-item" {...props} />
  );
}

const sidebarMenuButtonClasses =
  "peer/menu-button flex w-full items-center gap-2.5 overflow-hidden rounded-md px-2 py-1.5 text-left text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 group-data-[collapsible=icon]:!size-8 group-data-[collapsible=icon]:!justify-center group-data-[collapsible=icon]:!p-2 [&_svg]:size-4 [&_svg]:shrink-0";

interface SidebarMenuButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
  isActive?: boolean;
  tooltip?: string;
  tone?: "default" | "danger";
}

export const SidebarMenuButton = forwardRef<HTMLButtonElement, SidebarMenuButtonProps>(
  (
    {
      asChild = false,
      isActive = false,
      tooltip,
      tone = "default",
      className,
      onClick,
      ...props
    },
    ref,
  ) => {
    const { isMobile, state, setOpenMobile } = useSidebar();
    const Comp = asChild ? Slot : "button";
    // On mobile the rail is a sheet over the page: choosing a destination
    // must dismiss it, or the navigation looks like it did nothing.
    const handleClick = (event: MouseEvent<HTMLElement>) => {
      onClick?.(event as MouseEvent<HTMLButtonElement>);
      if (isMobile) setOpenMobile(false);
    };
    const button = (
      <Comp
        onClick={handleClick}
        className={cn(
          sidebarMenuButtonClasses,
          isActive
            ? "bg-indigo-100 text-indigo-800 font-semibold hover:bg-indigo-100"
            : tone === "danger"
              ? "text-red-700 hover:bg-red-50 hover:text-red-800"
              : "text-stone-600 hover:bg-stone-100 hover:text-stone-900",
          className,
        )}
        data-active={isActive}
        data-sidebar="menu-button"
        data-slot="sidebar-menu-button"
        ref={ref}
        {...props}
      />
    );

    if (!tooltip) return button;

    return (
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{button}</TooltipPrimitive.Trigger>
        <TooltipContent
          className="font-medium"
          hidden={state !== "collapsed" || isMobile}
          side="right"
        >
          {tooltip}
        </TooltipContent>
      </TooltipPrimitive.Root>
    );
  },
);

SidebarMenuButton.displayName = "SidebarMenuButton";

export function SidebarMenuBadge({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded bg-indigo-600 px-1 font-mono text-[10px] font-semibold tabular-nums text-white group-data-[collapsible=icon]:hidden",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarSeparator({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("mx-2 h-px w-[calc(100%-1rem)] shrink-0 bg-stone-200", className)}
      {...props}
    />
  );
}

export { SIDEBAR_COOKIE_NAME };
