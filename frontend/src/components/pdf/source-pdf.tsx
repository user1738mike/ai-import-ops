import { Loader2 } from "lucide-react";
import { useMemo } from "react";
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

  return (
    <PdfViewerBoundary onViewerError={onError}>
      <PdfDocument
        file={file}
        loading={
          <p className="flex items-center gap-2 p-6 text-[12px] text-stone-600" role="status">
            <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
            Rendering source PDF…
          </p>
        }
        onLoadError={(pdfError) => onError(pdfError.message)}
        onLoadSuccess={({ numPages }) => onDocumentLoaded(numPages)}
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
