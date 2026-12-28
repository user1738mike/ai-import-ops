import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PdfViewerBoundary } from "./pdf-viewer-boundary";

/**
 * react-pdf 11 calls `React.use`, which this React 18 app does not have, and it
 * throws from inside `<Document>`. Whatever the cause, the pane must lose itself
 * and not the workbench around it.
 */
describe("PdfViewerBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("keeps the audit column alive when the viewer throws", () => {
    const onViewerError = vi.fn();
    function Broken(): never {
      throw new TypeError("(0 , import_react3.use) is not a function");
    }

    render(
      <div>
        <p>discrepancy inspector</p>
        <PdfViewerBoundary onViewerError={onViewerError}>
          <Broken />
        </PdfViewerBoundary>
      </div>,
    );

    expect(screen.getByText("discrepancy inspector")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("The PDF viewer could not start");
    expect(onViewerError).toHaveBeenCalledWith(
      "(0 , import_react3.use) is not a function",
    );
  });

  it("renders the viewer untouched when nothing throws", () => {
    render(
      <PdfViewerBoundary onViewerError={vi.fn()}>
        <p>page one</p>
      </PdfViewerBoundary>,
    );

    expect(screen.getByText("page one")).toBeInTheDocument();
  });
});
