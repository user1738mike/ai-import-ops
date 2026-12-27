import { Loader2, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Alert } from "../ui/alert";
import { Button } from "../ui/button";

/** The three-state contract: loading copy, actionable empty, crimson error. */
export function LoadingState({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-stone-500" role="status">
      <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
      {label}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="mx-3 my-3 rounded-md border border-dashed border-stone-300 bg-white/60 p-8 text-center">
      <p className="text-[13px] font-semibold text-stone-800">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-stone-500">
        {description}
      </p>
      {action ? <div className="mt-3 flex justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  title = "Request failed",
}: {
  message: string;
  onRetry?: () => void;
  title?: string;
}) {
  return (
    <Alert
      action={
        onRetry ? (
          <Button onClick={onRetry} size="small" variant="outline">
            <TriangleAlert aria-hidden="true" />
            Retry request
          </Button>
        ) : undefined
      }
      title={title}
      tone="error"
    >
      {message}
    </Alert>
  );
}
