import { forwardRef, type ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/utils";

interface ShimmerButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  shimmerColor?: string;
  shimmerDuration?: string;
}

/**
 * The one primary header CTA. A single highlight sweeps across on hover only;
 * nothing animates while the pointer is elsewhere.
 */
export const ShimmerButton = forwardRef<HTMLButtonElement, ShimmerButtonProps>(
  (
    {
      className,
      children,
      shimmerColor = "rgba(255,255,255,0.45)",
      shimmerDuration = "900ms",
      type = "button",
      ...props
    },
    ref,
  ) => (
    <button
      className={cn(
        "group relative inline-flex items-center justify-center gap-1.5 overflow-hidden rounded-md bg-indigo-600 px-3 text-xs font-medium text-white shadow-xs transition-colors hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0",
        className,
      )}
      ref={ref}
      type={type}
      {...props}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent to-transparent opacity-0 transition-opacity duration-150 group-hover:animate-shimmer group-hover:opacity-100 group-focus-visible:animate-shimmer group-focus-visible:opacity-100 motion-reduce:hidden"
        style={{ backgroundImage: `linear-gradient(90deg, transparent, ${shimmerColor}, transparent)`, animationDuration: shimmerDuration }}
      />
      <span className="relative inline-flex items-center gap-1.5">{children}</span>
    </button>
  ),
);

ShimmerButton.displayName = "ShimmerButton";
