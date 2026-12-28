"use client";

/**
 * One owner for the keyboard-shortcuts overlay.
 *
 * The overlay is global state, not a menu-local trick: the profile dropdown, the
 * "?" key anywhere in the shell, and (later) the exception queue all need to open
 * the same sheet, so the state lives above the shell frame in a React context —
 * this project has no zustand and does not need one for a boolean.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export interface ShortcutBinding {
  keys: string;
  action: string;
  /** Shown slightly muted: works, but outside the queue's own key map. */
  scope?: string;
}

/** The queue bindings the overlay documents. Implemented in the queue, not here. */
export const SHORTCUT_BINDINGS: readonly ShortcutBinding[] = [
  { keys: "J / K", action: "Move down / up the queue" },
  { keys: "Enter", action: "Accept the recommended document" },
  { keys: "E", action: "Edit the disputed field" },
  { keys: "O", action: "Override with a written reason" },
  { keys: "P", action: "Run KRA pre-flight" },
  { keys: "U", action: "Share the client link" },
  { keys: "Ctrl / ⌘ + K", action: "Search shipments", scope: "everywhere" },
  { keys: "?", action: "Show this list", scope: "everywhere" },
];

interface ShortcutsContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
}

const ShortcutsContext = createContext<ShortcutsContextValue | null>(null);

/** True when the event would land in text the user is typing. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable ||
    target.getAttribute("role") === "textbox"
  );
}

export function ShortcutsProvider({ children }: { children: ReactNode }) {
  const [open, setOpenState] = useState(false);
  const setOpen = useCallback((next: boolean) => setOpenState(next), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenState((current) => (current ? false : current));
        return;
      }
      if (event.key !== "?") return;
      // Shift+/ is "?" on most layouts; a modified "?" belongs to the browser.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      event.preventDefault();
      setOpenState((current) => !current);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const value = useMemo(() => ({ open, setOpen }), [open, setOpen]);
  return <ShortcutsContext.Provider value={value}>{children}</ShortcutsContext.Provider>;
}

export function useShortcuts(): ShortcutsContextValue {
  const value = useContext(ShortcutsContext);
  if (!value) throw new Error("useShortcuts must be used inside ShortcutsProvider");
  return value;
}
