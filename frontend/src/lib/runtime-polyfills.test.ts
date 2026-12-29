import { afterEach, describe, expect, it, vi } from "vitest";

import { installRuntimePolyfills } from "./runtime-polyfills";

/**
 * pdf.js 4.x calls `Promise.withResolvers()` for every document load. Browsers
 * older than Chrome 119 / Safari 17.4 / Firefox 121 throw a TypeError there,
 * inside react-pdf's `<Document>`, which is what used to blank the workbench.
 */

type WithResolvers = { withResolvers?: unknown };

const target = Promise as WithResolvers;
const original = target.withResolvers;

afterEach(() => {
  target.withResolvers = original;
  vi.restoreAllMocks();
});

describe("installRuntimePolyfills", () => {
  it("installs a working Promise.withResolvers when the browser has none", async () => {
    delete target.withResolvers;

    installRuntimePolyfills();

    expect(typeof target.withResolvers).toBe("function");
    const { promise, resolve } = (
      target.withResolvers as () => { promise: Promise<number>; resolve: (value: number) => void }
    )();
    resolve(7);
    await expect(promise).resolves.toBe(7);
  });

  it("propagates rejection the way the specification does", async () => {
    delete target.withResolvers;
    installRuntimePolyfills();

    const { promise, reject } = (
      target.withResolvers as () => {
        promise: Promise<never>;
        reject: (reason: unknown) => void;
      }
    )();
    reject(new Error("document load failed"));
    await expect(promise).rejects.toThrow("document load failed");
  });

  it("leaves a native implementation untouched", () => {
    const native = vi.fn();
    target.withResolvers = native;

    installRuntimePolyfills();

    expect(target.withResolvers).toBe(native);
    expect(native).not.toHaveBeenCalled();
  });
});
