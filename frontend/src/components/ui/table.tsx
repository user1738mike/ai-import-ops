import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";

import { cn } from "../../lib/utils";

/** Dense audit table: 40px rows, 11px uppercase stone headers. */
export const Table = forwardRef<ElementRef<"table">, ComponentPropsWithoutRef<"table">>(
  ({ className, ...props }, ref) => (
    <div className="w-full overflow-auto">
      <table
        className={cn("w-full caption-bottom border-collapse text-[13px]", className)}
        ref={ref}
        {...props}
      />
    </div>
  ),
);
Table.displayName = "Table";

export function TableHeader(props: ComponentPropsWithoutRef<"thead">) {
  const { className, ...rest } = props;
  return (
    <thead
      className={cn("border-b border-stone-200 bg-stone-50/70", className)}
      {...rest}
    />
  );
}

export function TableBody(props: ComponentPropsWithoutRef<"tbody">) {
  const { className, ...rest } = props;
  return <tbody className={cn("[&_tr:last-child]:border-0", className)} {...rest} />;
}

export function TableRow(props: ComponentPropsWithoutRef<"tr">) {
  const { className, ...rest } = props;
  return (
    <tr
      className={cn(
        "border-b border-stone-100 transition-colors hover:bg-stone-50/90 data-[state=selected]:bg-indigo-50",
        className,
      )}
      {...rest}
    />
  );
}

export function TableHead(props: ComponentPropsWithoutRef<"th">) {
  const { className, ...rest } = props;
  return (
    <th
      className={cn(
        "h-9 px-3 text-left align-middle text-[11px] font-semibold uppercase tracking-wider text-stone-500",
        className,
      )}
      {...rest}
    />
  );
}

export function TableCell(props: ComponentPropsWithoutRef<"td">) {
  const { className, ...rest } = props;
  return <td className={cn("h-10 px-3 align-middle", className)} {...rest} />;
}

export function TableCaption(props: ComponentPropsWithoutRef<"caption">) {
  const { className, ...rest } = props;
  return (
    <caption className={cn("mt-2 text-[11px] text-stone-500", className)} {...rest} />
  );
}
