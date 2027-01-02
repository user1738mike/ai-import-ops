import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExportPack } from "../../lib/types";

const api = vi.hoisted(() => ({
  getExportPack: vi.fn(),
  downloadExportPack: vi.fn(),
}));

vi.mock("../../lib/api", () => ({ ...api, ApiError: class ApiError extends Error {} }));

function pack(overrides: Partial<ExportPack> = {}): ExportPack {
  return {
    shipment_id: 7,
    reference: "SHP-2026-0417",
    ready: true,
    blockers: [],
    gates: [
      { key: "discrepancies", label: "Audit clear", passed: true, detail: "No open finding." },
      {
        key: "documents",
        label: "Documents complete",
        passed: true,
        detail: "Every mandatory document is present and readable.",
      },
      { key: "valuation", label: "Valuation saved", passed: true, detail: "Saved today." },
      {
        key: "preflight",
        label: "KRA pre-flight clear",
        passed: true,
        detail: "No pre-flight blocker.",
      },
    ],
    check_rules_version: "acd_v1",
    checked_at: "2026-12-29T09:00:00Z",
    preflight_status: "clear",
    preflight_checked_at: "2026-12-29T10:00:00Z",
    generated_at: "2026-12-29T10:05:00Z",
    downloads: [
      {
        key: "customs_entry_csv",
        label: "Customs entry CSV",
        format: "CSV",
        url: "/api/shipments/7/export/csv/",
        enabled: true,
      },
      {
        key: "audit_report",
        label: "Audit report",
        format: "JSON",
        url: "/api/shipments/7/export/audit-report/",
        enabled: true,
      },
      {
        key: "cost_summary",
        label: "Cost summary",
        format: "JSON",
        url: "/api/shipments/7/export/cost-summary/",
        enabled: true,
      },
    ],
    ...overrides,
  };
}

async function renderDialog(
  props: {
    onEditShipment?: (field: "bill_or_awb_number" | "importer_client") => void;
  } = {},
) {
  const { ExportPackDialog } = await import("./export-pack-dialog");
  render(
    <MemoryRouter>
      <ExportPackDialog
        onEditShipment={props.onEditShipment}
        onOpenChange={() => {}}
        open
        reference="SHP-2026-0417"
        shipmentId={7}
      />
    </MemoryRouter>,
  );
}

describe("the export dialog and the pre-flight gate", () => {
  beforeEach(() => {
    api.getExportPack.mockReset();
  });

  it("says the pre-flight is clear and enables every download", async () => {
    api.getExportPack.mockResolvedValue(pack());
    await renderDialog();

    expect(await screen.findByText("KRA pre-flight clear")).toBeInTheDocument();
    expect(screen.getByText(/Pre-flight clear ·/)).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: /Download/ })) {
      expect(button).toBeEnabled();
    }
  });

  it("lists a pre-flight blocker, disables the downloads, and links to the file", async () => {
    api.getExportPack.mockResolvedValue(
      pack({
        ready: false,
        preflight_status: "blocked",
        blockers: [
          {
            code: "preflight:container_iso6346",
            message: "Container number MSKU9048210 fails the ISO 6346 checksum.",
          },
        ],
        gates: [
          { key: "discrepancies", label: "Audit clear", passed: true, detail: "No open finding." },
          {
            key: "documents",
            label: "Documents complete",
            passed: true,
            detail: "Every mandatory document is present and readable.",
          },
          { key: "valuation", label: "Valuation saved", passed: true, detail: "Saved today." },
          {
            key: "preflight",
            label: "KRA pre-flight clear",
            passed: false,
            detail: "1 pre-flight blocker(s).",
          },
        ],
        downloads: pack().downloads.map((item) => ({ ...item, enabled: false })),
      }),
    );
    await renderDialog();

    expect(
      await screen.findByText("Container number MSKU9048210 fails the ISO 6346 checksum."),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Pre-flight/).textContent).toContain("Pre-flight blocked");
    for (const button of screen.getAllByRole("button", { name: /Download/ })) {
      expect(button).toBeDisabled();
    }
    // The pre-flight resets on the workbench, so "Resolve" goes there.
    expect(screen.getByRole("link", { name: "Resolve" })).toHaveAttribute(
      "href",
      "/shipments/7/verify",
    );
  });

  it("opens Edit shipment from Resolve on the B/L-number and importer-client blockers", async () => {
    const user = userEvent.setup();
    const onEditShipment = vi.fn();
    api.getExportPack.mockResolvedValue(
      pack({
        ready: false,
        preflight_status: "blocked",
        blockers: [
          {
            code: "preflight:bl_number_format",
            message: "The file has no bill of lading number.",
          },
          {
            code: "preflight:importer_pin",
            message:
              "The file is not attached to an importer client, so no PIN can be checked.",
          },
        ],
      }),
    );
    await renderDialog({ onEditShipment });

    expect(
      await screen.findByText("The file has no bill of lading number."),
    ).toBeInTheDocument();
    const resolves = screen.getAllByRole("button", { name: "Resolve" });
    expect(resolves).toHaveLength(2);

    await user.click(resolves[0]!);
    expect(onEditShipment).toHaveBeenCalledWith("bill_or_awb_number");

    await user.click(resolves[1]!);
    expect(onEditShipment).toHaveBeenCalledWith("importer_client");
  });

  it("treats a pre-flight that never ran as a blocker with its own link", async () => {
    api.getExportPack.mockResolvedValue(
      pack({
        ready: false,
        preflight_status: null,
        preflight_checked_at: null,
        blockers: [
          {
            code: "preflight_not_run",
            message: "Run the KRA pre-flight before exporting the entry pack.",
          },
        ],
        gates: [
          { key: "discrepancies", label: "Audit clear", passed: true, detail: "No open finding." },
          {
            key: "documents",
            label: "Documents complete",
            passed: true,
            detail: "Every mandatory document is present and readable.",
          },
          { key: "valuation", label: "Valuation saved", passed: true, detail: "Saved today." },
          {
            key: "preflight",
            label: "KRA pre-flight clear",
            passed: false,
            detail: "The KRA pre-flight has not run.",
          },
        ],
      }),
    );
    await renderDialog();

    expect(
      await screen.findByText("Run the KRA pre-flight before exporting the entry pack."),
    ).toBeInTheDocument();
    expect(screen.getByText(/Pre-flight not run/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Resolve" })).toHaveAttribute(
      "href",
      "/shipments/7/verify",
    );
    await waitFor(() => expect(api.getExportPack).toHaveBeenCalledWith(7, expect.anything()));
  });
});
