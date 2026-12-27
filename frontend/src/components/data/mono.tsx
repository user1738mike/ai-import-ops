import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/** Every reconcilable figure: monospaced, tabular, never reflowing mid-column. */
export function Mono({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      className={cn("font-mono text-[12px] tabular-nums", className)}
      style={{ fontVariantNumeric: "tabular-nums" }}
      title={title}
    >
      {children}
    </span>
  );
}
