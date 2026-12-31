import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import {
  SHORTCUT_BINDINGS,
  ShortcutsProvider,
  useShortcuts,
} from "./shortcuts-store";

function Probe() {
  const { open } = useShortcuts();
  return <p data-testid="state">{open ? "open" : "closed"}</p>;
}

function renderProbe() {
  return render(
    <ShortcutsProvider>
      <Probe />
      <input aria-label="Search" />
      <textarea aria-label="Notes" />
    </ShortcutsProvider>,
  );
}

describe("shortcuts store", () => {
  it("toggles on ? and closes on Escape", async () => {
    const user = userEvent.setup();
    renderProbe();

    expect(screen.getByTestId("state")).toHaveTextContent("closed");
    await user.keyboard("?");
    expect(screen.getByTestId("state")).toHaveTextContent("open");

    await user.keyboard("?");
    expect(screen.getByTestId("state")).toHaveTextContent("closed");

    await user.keyboard("?");
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("state")).toHaveTextContent("closed");
  });

  it("never opens while the clerk is typing", async () => {
    const user = userEvent.setup();
    renderProbe();

    await user.click(screen.getByLabelText("Search"));
    await user.keyboard("?");
    expect(screen.getByTestId("state")).toHaveTextContent("closed");

    await user.click(screen.getByLabelText("Notes"));
    await user.keyboard("?");
    expect(screen.getByTestId("state")).toHaveTextContent("closed");
  });

  it("lists the Verify delete shortcut", () => {
    expect(SHORTCUT_BINDINGS).toContainEqual(
      expect.objectContaining({ keys: "D", action: "Delete the focused document" }),
    );
  });

  it("ignores ? held with a modifier, which belongs to the browser", async () => {
    const user = userEvent.setup();
    renderProbe();

    await user.keyboard("{Control>}?{/Control}");
    await user.keyboard("{Meta>}?{/Meta}");

    expect(screen.getByTestId("state")).toHaveTextContent("closed");
  });
});
