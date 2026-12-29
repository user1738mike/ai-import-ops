import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A stub of react-pdf: the real one needs a worker, a canvas and a PDF, none of
 * which exist under jsdom — but every failure path exercised below is ours.
 */
const { workerOptions } = vi.hoisted(() => ({ workerOptions: { workerSrc: "" } }));

interface StubDocumentProps {
  children: React.ReactNode;
  file: { url: string };
  loading: React.ReactNode;
  /** Called by the stub: "broken" files fail, "good" ones load, others hang. */
  onLoadError: (error: Error) => void;
  onLoadSuccess: (payload: { numPages: number }) => void;
}

vi.mock("react-pdf", () => ({
  pdfjs: { GlobalWorkerOptions: workerOptions },
  Document: ({ children, file, loading, onLoadError, onLoadSuccess }: StubDocumentProps) => {
    if (file.url.includes("explodes")) {
      // react-pdf throws from inside <Document> when its engine fails — the
      // "The above error occurred in the <ForwardRef(Document2)> component"
      // failure that used to unmount the whole workbench.
      throw new Error("Cannot read properties of undefined (reading 'withResolvers')");
    }
    useEffect(() => {
      if (file.url.includes("broken")) onLoadError(new Error("Invalid PDF structure."));
      if (file.url.includes("good")) onLoadSuccess({ numPages: 3 });
      // Any other URL never settles, which is what pdf.js does when its worker
      // script is fetched as HTML.
    }, [file.url, onLoadError, onLoadSuccess]);
    return (
      <div>
        {loading}
        {children}
      </div>
    );
  },
  Page: () => <div data-testid="pdf-page" />,
}));

async function renderViewer(url = "/api/documents/11/file/") {
  const { default: SourcePdf } = await import("./source-pdf");
  const onDocumentLoaded = vi.fn();
  const onError = vi.fn();
  render(
    <SourcePdf
      onDocumentLoaded={onDocumentLoaded}
      onError={onError}
      page={1}
      rotate={0}
      scale={1}
      url={url}
    />,
  );
  return { onDocumentLoaded, onError };
}

describe("SourcePdf", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps pdf.js pointed at its worker script", async () => {
    // Vite rewrites `new URL(..., import.meta.url)` into the real worker URL in
    // dev and into a hashed asset in the build; losing the assignment instead
    // makes pdf.js fall back to a fake worker that cannot parse anything.
    await renderViewer();

    expect(workerOptions.workerSrc).toMatch(/pdf\.worker\.min\.mjs$/);
  });

  it("forwards pdf.js's load error instead of leaving the pane empty", async () => {
    const { onError } = await renderViewer("/api/documents/11/file/broken");

    expect(onError).toHaveBeenCalledWith("Invalid PDF structure.");
  });

  it("reports the page count and stays quiet when the document loads", async () => {
    vi.useFakeTimers();
    const { onDocumentLoaded, onError } = await renderViewer("/api/documents/11/file/good");

    expect(onDocumentLoaded).toHaveBeenCalledWith(3);

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(onError).not.toHaveBeenCalled();
    expect(screen.getByTestId("pdf-page")).toBeInTheDocument();
  });

  it("gives up on a viewer that never settles and says so", async () => {
    vi.useFakeTimers();
    const { onError } = await renderViewer("/api/documents/11/file/slow");

    expect(screen.getByRole("status")).toHaveTextContent("Rendering source PDF…");
    expect(onError).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatch(/did not finish rendering/i);
  });

  it("restarts the watchdog for the next document", async () => {
    vi.useFakeTimers();
    const { default: SourcePdf } = await import("./source-pdf");
    const onError = vi.fn();
    const { rerender } = render(
      <SourcePdf
        onDocumentLoaded={() => {}}
        onError={onError}
        page={1}
        rotate={0}
        scale={1}
        url="/api/documents/11/file/slow"
      />,
    );

    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    rerender(
      <SourcePdf
        onDocumentLoaded={() => {}}
        onError={onError}
        page={1}
        rotate={0}
        scale={1}
        url="/api/documents/12/file/slow"
      />,
    );

    // The first document's clock must not fire against the second one.
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("SourcePdf when react-pdf throws from inside <Document>", () => {
  const originalConsoleError = console.error;

  afterEach(() => {
    console.error = originalConsoleError;
  });

  it("keeps the failure inside the pane and tells the workbench", async () => {
    const errors: string[] = [];
    console.error = vi.fn((...args: unknown[]) => {
      errors.push(args.map((value) => String(value)).join(" "));
    });

    const { onError } = await renderViewer("/api/documents/11/file/explodes");

    expect(screen.getByText("The PDF viewer could not start")).toBeInTheDocument();
    expect(screen.getByText(/The audit column still works/)).toBeInTheDocument();
    expect(onError).toHaveBeenCalledWith(
      "Cannot read properties of undefined (reading 'withResolvers')",
    );

    // The boundary, not the root, is the component React asked to recover.
    expect(errors.join("\n")).toContain("PdfViewerBoundary");
  });
});
