import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type ButtonHTMLAttributes } from "react";

import { cn } from "../../lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-indigo-600 text-white shadow-xs hover:bg-indigo-700",
        outline:
          "border border-stone-200 bg-white text-stone-700 shadow-xs hover:bg-stone-50 hover:text-stone-900",
        ghost: "text-stone-600 hover:bg-stone-100 hover:text-stone-900",
        subtle: "bg-indigo-100 text-indigo-800 hover:bg-indigo-200",
        destructive: "bg-red-600 text-white shadow-xs hover:bg-red-700",
        link: "text-indigo-700 underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-3 text-[13px] [&_svg]:size-4",
        xs: "h-7 px-2 text-[11px] [&_svg]:size-3.5",
        small: "h-8 px-2.5 text-xs [&_svg]:size-3.5",
        large: "h-10 px-4 text-[13px] [&_svg]:size-4",
        icon: "size-8 [&_svg]:size-4",
        "icon-xs": "size-7 [&_svg]:size-3.5",
        "icon-sm": "size-6 [&_svg]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, size, variant, type = "button", ...props }, ref) => (
    <button
      className={cn(buttonVariants({ className, size, variant }))}
      ref={ref}
      type={type}
      {...props}
    />
  ),
);

Button.displayName = "Button";

export { buttonVariants };
