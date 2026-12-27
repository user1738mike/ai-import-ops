import { forwardRef, type InputHTMLAttributes } from "react";

import { cn } from "../../lib/utils";

interface NumberInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> {
  value: string;
  onValueChange: (value: string) => void;
  /** Maximum digits after the decimal point; typing more is refused, not rounded. */
  decimals?: number;
  allowNegative?: boolean;
}

/**
 * Strict decimal entry (Origin UI pattern): the field only ever holds a
 * well-formed decimal string, so a rate typed as "129.5.0" cannot reach the API.
 */
export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(
  ({ className, value, onValueChange, decimals = 6, allowNegative = false, ...props }, ref) => {
    function sanitise(raw: string): string {
      const sign = allowNegative && raw.trim().startsWith("-") ? "-" : "";
      const body = raw.replace(/[^0-9.]/g, "");
      const [whole, ...rest] = body.split(".");
      const fraction = rest.join("").slice(0, decimals);
      if (!body.includes(".")) return `${sign}${whole}`;
      return `${sign}${whole}.${fraction}`;
    }

    return (
      <input
        className={cn(
          "flex h-8 w-full rounded-md border border-stone-200 bg-white px-2.5 text-right font-mono text-[12px] tabular-nums text-stone-900 shadow-[0_1px_2px_rgba(28,25,23,0.03)] outline-none transition-colors placeholder:text-stone-400 hover:border-stone-300 focus-visible:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500/30 disabled:cursor-not-allowed disabled:bg-stone-50 disabled:opacity-60 aria-[invalid=true]:border-red-300",
          className,
        )}
        inputMode="decimal"
        onChange={(event) => onValueChange(sanitise(event.currentTarget.value))}
        ref={ref}
        type="text"
        value={value}
        {...props}
      />
    );
  },
);

NumberInput.displayName = "NumberInput";
