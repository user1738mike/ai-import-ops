import type { CSSProperties } from "react";

import { cn } from "../../lib/utils";

interface BorderBeamProps {
  /** Length of the travelling light, in pixels. */
  size?: number;
  duration?: number;
  delay?: number;
  colorFrom?: string;
  colorTo?: string;
  className?: string;
}

/**
 * A single indigo light travelling the border of the focused discrepancy card.
 * Purely positional feedback: reduced-motion viewers see a static ring instead.
 */
export function BorderBeam({
  size = 120,
  duration = 8,
  delay = 0,
  colorFrom = "#4f46e5",
  colorTo = "#c7d2fe",
  className,
}: BorderBeamProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 rounded-[inherit] border border-transparent [mask-clip:padding-box,border-box] [mask-composite:intersect] [mask-image:linear-gradient(transparent,transparent),linear-gradient(#000,#000)]",
        className,
      )}
    >
      <div
        className="absolute aspect-square animate-beam bg-gradient-to-l from-[var(--beam-from)] via-[var(--beam-to)] to-transparent motion-reduce:hidden"
        style={
          {
            width: size,
            offsetPath: `rect(0 auto auto 0 round ${size}px)`,
            animationDuration: `${duration}s`,
            animationDelay: `-${delay}s`,
            "--beam-from": colorFrom,
            "--beam-to": colorTo,
          } as CSSProperties
        }
      />
    </div>
  );
}
