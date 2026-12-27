import { useEffect, useMemo, useRef } from "react";

import { cn } from "../../lib/utils";

interface NumberTickerProps {
  value: number;
  /** Decimal places to render; counts stay at zero. */
  decimalPlaces?: number;
  durationMs?: number;
  className?: string;
}

/**
 * Counts a point-in-time figure up once on load. These triage counts are
 * snapshots, not a time series, so nothing here loops or trends.
 *
 * The final value is painted first and is what a reduced-motion viewer, a
 * screenshot, or a still DOM keeps: only the numeric text is re-painted, and
 * only while the animation is actually running.
 */
export function NumberTicker({
  value,
  decimalPlaces = 0,
  durationMs = 380,
  className,
}: NumberTickerProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const formatted = useMemo(
    () =>
      Intl.NumberFormat("en-US", {
        minimumFractionDigits: decimalPlaces,
        maximumFractionDigits: decimalPlaces,
        useGrouping: false,
      }).format(value),
    [decimalPlaces, value],
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.textContent = formatted;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion || value === 0 || typeof requestAnimationFrame !== "function") {
      return;
    }

    const factor = 10 ** decimalPlaces;
    let frame = 0;
    const started = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - started) / durationMs);
      const eased = 1 - (1 - progress) ** 3;
      node.textContent = Intl.NumberFormat("en-US", {
        minimumFractionDigits: decimalPlaces,
        maximumFractionDigits: decimalPlaces,
        useGrouping: false,
      }).format(Math.round(eased * value * factor) / factor);
      if (progress < 1) frame = requestAnimationFrame(step);
      else node.textContent = formatted;
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [decimalPlaces, durationMs, formatted, value]);

  return (
    <span className={cn("inline-block font-mono tabular-nums", className)} ref={ref}>
      {formatted}
    </span>
  );
}
