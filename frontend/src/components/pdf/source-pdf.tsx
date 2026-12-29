import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { Document as PdfDocument, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

import { PdfViewerBoundary } from "./pdf-viewer-boundary";

/**
 * The source-document renderer, isolated behind a lazy boundary.
 *
 * pdf.js is the heaviest and most environment-sensitive dependency in the app
 * (worker script, canvas, ES2024 helpers such as Promise.withResolvers). Keeping
 * it out of the workbench module means a browser that cannot start pdf.js loses
 * the PDF pane, not the audit screen around it — and the workbench chunk stays
 * small for reviewers who only read the discrepancy column.
 */
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

/**
 * How long the pane waits for pdf.js before it stops pretending to load.
 *
 * A failed worker handshake in pdf.js can leave the loading task pending
 * forever; the reviewer then stares at a spinner with no way out. Timing out
 * turns that silence into the same honest message a hard failure produces.
 */
const LOAD_TIMEOUT_MS = 20_000;

export interface SourcePdfProps {
  /** Session-authenticated URL of the filed PDF. */
  url: string;
  page: number;
  /** Explicit zoom; ignored when `width` is set by Fit Width. */
  scale: number;
  width?: number;
  rotate: number;
  onDocumentLoaded: (numPages: number) => void;
  onError: (message: string) => void;
}

export default function SourcePdf({
  url,
  page,
  scale,
  width,
  rotate,
  onDocumentLoaded,
  onError,
}: SourcePdfProps) {
  // react-pdf reloads the document whenever the file prop changes identity, so
  // this must not be an inline literal — otherwise every keystroke in the field
  // inspector re-fetches the PDF.
  const file = useMemo(() => ({ url, withCredentials: true }), [url]);

  // Callbacks are re-created on every workbench render; holding them in a ref
  // keeps the watchdog from restarting on each of those renders.
  const onErrorRef = useRef(onError);
  const onLoadedRef = useRef(onDocumentLoaded);
  onErrorRef.current = onError;
  onLoadedRef.current = onDocumentLoaded;

  // Which document the viewer has finished with. Comparing URLs rather than
  // clearing a boolean matters: a page that loads synchronously settles before
  // this component's own effect runs, and a reset would erase that.
  const settledUrl = useRef<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (settledUrl.current === url) return;
      onErrorRef.current(
        "The source PDF did not finish rendering. The file may be large, or this browser could not start the viewer.",
      );
    }, LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [url]);

  return (
    <PdfViewerBoundary onViewerError={onError}>
      <PdfDocument
        error={
          <p className="p-6 text-[12px] text-stone-600" role="alert">
            The source document could not be read.
          </p>
        }
        file={file}
        loading={
          <p className="flex items-center gap-2 p-6 text-[12px] text-stone-600" role="status">
            <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
            Rendering source PDF…
          </p>
        }
        onLoadError={(pdfError) => {
          settledUrl.current = url;
          onErrorRef.current(pdfError.message);
        }}
        onLoadSuccess={({ numPages }) => {
          settledUrl.current = url;
          onLoadedRef.current(numPages);
        }}
        options={{ withCredentials: true }}
      >
        <Page
          pageNumber={page}
          renderAnnotationLayer
          renderTextLayer
          rotate={rotate}
          scale={width ? undefined : scale}
          width={width}
        />
      </PdfDocument>
    </PdfViewerBoundary>
  );
}
