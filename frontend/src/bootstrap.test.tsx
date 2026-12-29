import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  installBlankWatch,
  installGlobalFailureWatch,
  mountTerminal,
  renderBootFailure,
} from "./bootstrap";
import { BUILD_ID } from "./lib/build-id";

/**
 * The blank page is the bug this file exists for. React 18 unmounts the root
 * when a render throws, which leaves a white document with no clue; a bundle
 * that never executes leaves the same white document. Each test below fails if a
 * future change lets a failure get back to a completely empty screen.
 */

const originalConsoleError = console.error;

afterEach(() => {
  cleanup();
  console.error = originalConsoleError;
  document.body.innerHTML = "";
});

function container(): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
}

function Boom(): never {
  throw new Error("Extraction pipeline exploded");
}

describe("mountTerminal", () => {
  it("draws the tree it is given", async () => {
    const host = container();
    let root: ReturnType<typeof mountTerminal>;
    await act(async () => {
      root = mountTerminal(host, <p>Control Tower</p>);
    });

    expect(host.textContent).toContain("Control Tower");
    act(() => root.unmount());
  });

  it("draws the reason instead of leaving a white page when a screen throws", async () => {
    console.error = vi.fn();
    const host = container();
    let root: ReturnType<typeof mountTerminal>;
    await act(async () => {
      root = mountTerminal(host, <Boom />);
    });

    // The important half of the assertion: not empty.
    expect(host.textContent).toContain("The terminal stopped before it could draw this screen");
    expect(host.textContent).toContain("Extraction pipeline exploded");
    expect(host.textContent).toContain("Reload the terminal");
    act(() => root.unmount());
  });
});

describe("build identity", () => {
  it("is a non-empty id, so a console paste names the running code", () => {
    expect(BUILD_ID.length).toBeGreaterThan(0);
  });

  it("is stamped on the document when the terminal mounts", async () => {
    const host = container();
    await act(async () => {
      mountTerminal(host, <p>Control Tower</p>);
    });

    expect(document.documentElement.dataset.build).toBe(BUILD_ID);
  });

  it("is printed in the failure panel, so a screenshot is enough", () => {
    const host = container();
    renderBootFailure(host, new Error("Failed to fetch dynamically imported module"));

    expect(host.textContent).toContain(`build ${BUILD_ID}`);
  });
});

describe("renderBootFailure", () => {
  it("fills an empty container with a readable failure", () => {
    const host = container();
    renderBootFailure(host, new Error("Failed to fetch dynamically imported module"));

    expect(host.childElementCount).toBeGreaterThan(0);
    expect(host.textContent).toContain("The terminal could not start");
    expect(host.textContent).toContain("Failed to fetch dynamically imported module");
    expect(host.querySelector("button")).not.toBeNull();
  });

  it("replaces whatever was there rather than stacking panels", () => {
    const host = container();
    renderBootFailure(host, new Error("first"));
    renderBootFailure(host, new Error("second"));

    expect(host.querySelectorAll("main")).toHaveLength(1);
    expect(host.textContent).toContain("second");
    expect(host.textContent).not.toContain("first");
  });
});

describe("installGlobalFailureWatch", () => {
  it("explains an unhandled rejection that arrives before anything is drawn", () => {
    const host = container();
    const stop = installGlobalFailureWatch(host);

    const event = new Event("unhandledrejection") as Event & { reason?: unknown };
    Object.defineProperty(event, "reason", { value: new Error("Chunk load failed") });
    window.dispatchEvent(event);

    expect(host.textContent).toContain("Chunk load failed");
    stop();
  });

  it("never overwrites a screen that did render", () => {
    const host = container();
    host.append(document.createElement("main"));
    const stop = installGlobalFailureWatch(host);

    const event = new Event("unhandledrejection") as Event & { reason?: unknown };
    Object.defineProperty(event, "reason", { value: new Error("late rejection") });
    window.dispatchEvent(event);

    expect(host.textContent).toBe("");
    stop();
  });
});

describe("installBlankWatch", () => {
  it("reports a root that mounted but drew nothing", async () => {
    const host = container();
    const stop = installBlankWatch(host, 10);

    await vi.waitFor(() => expect(host.textContent).toContain("The terminal drew nothing"));
    stop();
  });

  it("stays quiet while a screen is on the page", async () => {
    const host = container();
    const stop = installBlankWatch(host, 10);
    host.append(document.createElement("main"));

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(host.textContent).toBe("");
    stop();
  });
});

describe("index.html", () => {
  /**
   * The document has to say something before any JavaScript runs: that is the
   * only guard left when the bundle itself is what failed.
   */
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

  it("starts with a visible panel inside #root", () => {
    expect(html).toContain('<div id="root">');
    expect(html).toContain('id="boot-screen"');
    expect(html).toContain("Starting the operations terminal");
  });

  it("turns that panel into an explanation when boot fails", () => {
    expect(html).toContain("addEventListener(\"error\"");
    expect(html).toContain("unhandledrejection");
    expect(html).toContain("id=\"boot-detail\"");
    expect(html).toContain("id=\"boot-reload\"");
  });
});
