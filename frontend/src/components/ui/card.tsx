import { forwardRef, type HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

/** Elevated white panel: 1px stone border, 8px radius, 1px ambient shadow. */
export const Card = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      className={cn(
        "rounded-lg border border-stone-200 bg-white shadow-[0_1px_2px_rgba(28,25,23,0.04)]",
        className,
      )}
      ref={ref}
      {...props}
    />
  ),
);

Card.displayName = "Card";

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      className={cn("flex items-start justify-between gap-3 px-4 py-3", className)}
      ref={ref}
      {...props}
    />
  ),
);

CardHeader.displayName = "CardHeader";

export const CardTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(
  ({ className, ...props }, ref) => (
    <h3
      className={cn("text-[13px] font-semibold tracking-tight text-stone-900", className)}
      ref={ref}
      {...props}
    />
  ),
);

CardTitle.displayName = "CardTitle";

export const CardDescription = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement>>(
  ({ className, ...props }, ref) => (
    <p className={cn("mt-0.5 text-[12px] text-stone-500", className)} ref={ref} {...props} />
  ),
);

CardDescription.displayName = "CardDescription";

export const CardBody = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div className={cn("px-4 py-3", className)} ref={ref} {...props} />
  ),
);

CardBody.displayName = "CardBody";

export const CardFooter = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      className={cn("flex items-center gap-2 border-t border-stone-100 px-4 py-2.5", className)}
      ref={ref}
      {...props}
    />
  ),
);

CardFooter.displayName = "CardFooter";
