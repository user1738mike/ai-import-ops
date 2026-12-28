import { Component, type ReactNode } from "react";

interface PdfViewerBoundaryProps {
  children: ReactNode;
  /** Hears about the failure so the workbench can say the same thing twice. */
  onViewerError: (message: string) => void;
}

interface PdfViewerBoundaryState {
  failed: boolean;
}

/**
 * Keeps a broken viewer inside its own pane.
 *
 * pdf.js and react-pdf are the most version-sensitive things in the app: react-pdf
 * 11 calls `React.use`, which does not exist before React 19, and an install that
 * drifts to it throws from inside `<Document>` on the first render. The page-level
 * boundary would catch that too, but it replaces the whole workbench; this one
 * loses only the source pane, which is the honest amount to lose, and says why.
 */
export class PdfViewerBoundary extends Component<
  PdfViewerBoundaryProps,
  PdfViewerBoundaryState
> {
  state: PdfViewerBoundaryState = { failed: false };

  static getDerivedStateFromError(): PdfViewerBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    this.props.onViewerError(error.message);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
        <p className="text-[13px] font-semibold text-stone-800" role="alert">
          The PDF viewer could not start
        </p>
        <p className="max-w-72 text-[12px] leading-[1.5] text-stone-600">
          The audit column still works: read the fields on the right and confirm them
          against the file in your own reader.
        </p>
      </div>
    );
  }
}
