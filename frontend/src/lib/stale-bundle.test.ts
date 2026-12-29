import { afterEach, describe, expect, it, vi } from "vitest";

import {
  looksLikeStaleBundle,
  reloadOnceForStaleBundle,
  resetStaleBundleGuard,
} from "./stale-bundle";

/**
 * The white page, reproduced as data: an old chunk graph throwing
 * `(0, import_react3.use) is not a function` before any error boundary existed.
 * These tests pin the detection, the single reload, and the anti-loop guard.
 */

afterEach(() => {
  resetStaleBundleGuard();
  vi.restoreAllMocks();
});

describe("looksLikeStaleBundle", () => {
  it("recognises the exact failure that blanked the workbench", () => {
    expect(
      looksLikeStaleBundle("(0 , import_react3.use) is not a function"),
    ).toBe(true);
  });

  it("recognises a chunk the server no longer serves", () => {
    expect(
      looksLikeStaleBundle(
        "Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/features/shipments/verify-page.tsx",
      ),
    ).toBe(true);
    expect(looksLikeStaleBundle("Importing a module script failed.")).toBe(true);
  });

  it("recognises two versions of one module in the same page", () => {
    expect(
      looksLikeStaleBundle(
        "The requested module '/src/lib/api.ts' does not provide an export named 'getSession'",
      ),
    ).toBe(true);
  });

  it("leaves ordinary application errors alone", () => {
    expect(looksLikeStaleBundle("Invalid PDF structure.")).toBe(false);
    expect(looksLikeStaleBundle("Shipment file unavailable")).toBe(false);
    expect(looksLikeStaleBundle("")).toBe(false);
  });
});

describe("reloadOnceForStaleBundle", () => {
  it("reloads the page for a stale bundle", () => {
    const reload = vi.fn();

    expect(reloadOnceForStaleBundle("(0 , import_react3.use) is not a function", { reload })).toBe(
      true,
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload for a real bug, so the message can be read", () => {
    const reload = vi.fn();

    expect(reloadOnceForStaleBundle("Invalid PDF structure.", { reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("refuses to loop when the reload did not fix anything", () => {
    const reload = vi.fn();
    let clock = 1_000;

    expect(
      reloadOnceForStaleBundle("is not a function", { now: () => clock, reload }),
    ).toBe(true);

    // The page comes back, the same stale chunk is served, the same error fires.
    clock += 2_000;
    expect(reloadOnceForStaleBundle("is not a function", { now: () => clock, reload })).toBe(
      false,
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("allows another attempt once the window has passed", () => {
    const reload = vi.fn();
    let clock = 1_000;

    reloadOnceForStaleBundle("is not a function", { now: () => clock, reload });
    clock += 61_000;

    expect(reloadOnceForStaleBundle("is not a function", { now: () => clock, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("survives a runtime with no sessionStorage", () => {
    const getItem = vi
      .spyOn(window.sessionStorage, "getItem")
      .mockImplementation(() => {
        throw new Error("SecurityError: storage is not available");
      });
    const setItem = vi
      .spyOn(window.sessionStorage, "setItem")
      .mockImplementation(() => {
        throw new Error("SecurityError: storage is not available");
      });
    const reload = vi.fn();

    expect(reloadOnceForStaleBundle("is not a function", { reload })).toBe(true);
    expect(reloadOnceForStaleBundle("is not a function", { reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    getItem.mockRestore();
    setItem.mockRestore();
  });
});
