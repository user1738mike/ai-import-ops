import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

export type PillTone = "red" | "amber" | "emerald" | "indigo" | "neutral";

const TONES: Record<PillTone, string> = {
  red: "bg-red-50 text-red-800 border-red-200",
  amber: "bg-amber-50 text-amber-800 border-amber-200",
  emerald: "bg-emerald-50 text-emerald-800 border-emerald-200",
  indigo: "bg-indigo-50 text-indigo-800 border-indigo-200",
  neutral: "bg-stone-50 text-stone-600 border-stone-200",
};

export function StatusPill({
  tone = "neutral",
  children,
  className,
}: {
  tone?: PillTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-tight whitespace-nowrap",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
