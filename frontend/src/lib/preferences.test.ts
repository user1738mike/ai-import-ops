import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  applyTheme,
  installPreferences,
  readStatus,
  readTheme,
  setTheme,
  STATUS_KEY,
  THEME_KEY,
  useStatusPreference,
  useThemePreference,
} from "./preferences";

describe("preferences", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
  });

  it("defaults to online and the light palette", () => {
    expect(readStatus()).toBe("online");
    expect(readTheme()).toBe("light");
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("applies and remembers the dark palette on the document", () => {
    setTheme("dark");

    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    setTheme("light");

    expect(window.localStorage.getItem(THEME_KEY)).toBe("light");
    expect(document.documentElement).not.toHaveClass("dark");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("treats a corrupt stored value as the default rather than crashing", () => {
    window.localStorage.setItem(STATUS_KEY, "on-fire");
    window.localStorage.setItem(THEME_KEY, "neon");
    expect(readStatus()).toBe("online");
    expect(readTheme()).toBe("light");
  });

  it("shares one status between every mounted menu", () => {
    const first = renderHook(() => useStatusPreference());
    const second = renderHook(() => useStatusPreference());
    expect(first.result.current[0]).toBe("online");

    act(() => first.result.current[1]("busy"));

    expect(first.result.current[0]).toBe("busy");
    expect(second.result.current[0]).toBe("busy");
    expect(window.localStorage.getItem(STATUS_KEY)).toBe("busy");
  });

  it("shares the theme the same way, and paints it once", () => {
    const first = renderHook(() => useThemePreference());
    const second = renderHook(() => useThemePreference());

    act(() => first.result.current[1]("dark"));

    expect(first.result.current[0]).toBe("dark");
    expect(second.result.current[0]).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");
  });

  it("puts a stored theme on the document before anything renders", () => {
    window.localStorage.setItem(THEME_KEY, "dark");

    const uninstall = installPreferences();
    try {
      expect(document.documentElement).toHaveClass("dark");
    } finally {
      uninstall();
    }
  });

  it("resolves a system preference to the operating system's choice", () => {
    applyTheme("system");
    // jsdom's matchMedia reports no preference, so system resolves to light.
    expect(document.documentElement).not.toHaveClass("dark");
  });
});
