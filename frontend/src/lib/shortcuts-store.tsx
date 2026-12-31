"use client";

/**
 * One owner for the keyboard-shortcuts overlay.
 *
 * The overlay is global state, not a menu-local trick: the profile dropdown, the
 * "?" key anywhere in the shell, and the exception queue all show the same sheet,
 * so the state lives above the shell frame in a React context — this project has
 * no zustand and does not need one for a boolean.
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

/**
 * What the overlay documents — and only what is wired.
 *
 * The queue implements J/K/Enter/E/O/Esc (see `features/queue/queue-page.tsx`);
 * the workbench implements J/K/Enter over the field list and D on a focused
 * document tab. A binding is listed
 * here only once a real keypress does something, which is why there is no "U"
 * for sharing a client link: the portal endpoint it needs does not exist yet.
 */
export const SHORTCUT_BINDINGS: readonly ShortcutBinding[] = [
  { keys: "J / K", action: "Move down / up the queue, or through fields", scope: "queue" },
  {
    keys: "Enter",
    action: "Accept the recommendation, or open the resolve drawer",
    scope: "queue",
  },
  { keys: "E", action: "Correct the value on the source document", scope: "queue" },
  { keys: "O", action: "Override the conflict with a reason", scope: "queue" },
  { keys: "Esc", action: "Close the drawer", scope: "queue" },
  { keys: "D", action: "Delete the focused document", scope: "verify" },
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
