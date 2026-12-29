/**
 * The two preferences the profile menu owns: presence status and theme.
 *
 * Both are device preferences, not account settings — there is no presence
 * service and no per-user theme column on the server, so inventing an endpoint
 * would be a promise the backend cannot keep. They live in `localStorage`
 * instead, which is honest: set "Away" on this browser and this browser says
 * Away until it is changed here.
 *
 * The store is read through `useSyncExternalStore` because two dropdowns are
 * mounted at once (the rail header and the global header). Choosing Dark in one
 * has to repaint the other immediately and both have to agree on reload, so the
 * value cannot live in component state.
 *
 * The theme is applied as the `dark` class on `<html>`; `tailwind.config.ts`
 * switches on `darkMode: "class"` for exactly this reason. `color-scheme` goes
 * with it so form controls, scrollbars and native pickers follow.
 */

import { useSyncExternalStore } from "react";

export type PresenceStatus = "online" | "away" | "busy";
export type ThemePreference = "light" | "dark" | "system";

export const STATUS_KEY = "ai-import-ops.profile.status";
export const THEME_KEY = "ai-import-ops.profile.theme";

/** Light is the terminal's default; the platform UI is a lit office, not a cave. */
const DEFAULT_STATUS: PresenceStatus = "online";
const DEFAULT_THEME: ThemePreference = "light";

const DARK_QUERY = "(prefers-color-scheme: dark)";

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Private mode, or storage denied by policy: fall back to the default.
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // A preference that cannot be stored is still applied for this page.
  }
}

export function readStatus(): PresenceStatus {
  const raw = read(STATUS_KEY);
  return raw === "away" || raw === "busy" ? raw : DEFAULT_STATUS;
}

export function readTheme(): ThemePreference {
  const raw = read(THEME_KEY);
  return raw === "dark" || raw === "system" ? raw : DEFAULT_THEME;
}

function prefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.(DARK_QUERY).matches === true;
}

/** Puts a theme on the document: the `dark` class plus `color-scheme`. */
export function applyTheme(theme: ThemePreference): void {
  if (typeof document === "undefined") {
    return;
  }
  const dark = theme === "dark" || (theme === "system" && prefersDark());
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

export function setStatus(status: PresenceStatus): void {
  write(STATUS_KEY, status);
  emit();
}

export function setTheme(theme: ThemePreference): void {
  write(THEME_KEY, theme);
  applyTheme(theme);
  emit();
}

/**
 * Called once before React mounts, so a stored dark theme is on the document
 * before the first paint instead of flashing white. Returns the cleanup for the
 * OS-theme listener (only consulted while the preference is "system").
 */
export function installPreferences(): () => void {
  applyTheme(readTheme());
  if (typeof window === "undefined" || !window.matchMedia) {
    return () => undefined;
  }
  const query = window.matchMedia(DARK_QUERY);
  const onSystemThemeChange = () => {
    if (readTheme() === "system") {
      applyTheme("system");
    }
  };
  query.addEventListener("change", onSystemThemeChange);
  // Another tab changing either preference: re-read and repaint this one.
  window.addEventListener("storage", emit);
  return () => {
    query.removeEventListener("change", onSystemThemeChange);
    window.removeEventListener("storage", emit);
  };
}

export function useStatusPreference(): readonly [PresenceStatus, (next: PresenceStatus) => void] {
  const status = useSyncExternalStore(subscribe, readStatus, () => DEFAULT_STATUS);
  return [status, setStatus] as const;
}

export function useThemePreference(): readonly [ThemePreference, (next: ThemePreference) => void] {
  const theme = useSyncExternalStore(subscribe, readTheme, () => DEFAULT_THEME);
  return [theme, setTheme] as const;
}
