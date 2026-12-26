import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";

import { cn } from "../../lib/utils";

export const Table = forwardRef<
  ElementRef<"table">,
  ComponentPropsWithoutRef<"table">
>(({ className, ...props }, ref) => (
  <div className="w-full overflow-auto">
    <table className={cn("w-full caption-bottom text-sm", className)} ref={ref} {...props} />
  </div>
));
Table.displayName = "Table";

export function TableHeader(props: ComponentPropsWithoutRef<"thead">) {
  const { className, ...rest } = props;
  return <thead className={cn("border-b border-slate-200 bg-slate-50/70", className)} {...rest} />;
}

export function TableBody(props: ComponentPropsWithoutRef<"tbody">) {
  const { className, ...rest } = props;
  return <tbody className={cn("[&_tr:last-child]:border-0", className)} {...rest} />;
}

export function TableRow(props: ComponentPropsWithoutRef<"tr">) {
  const { className, ...rest } = props;
  return <tr className={cn("border-b border-slate-100 transition-colors hover:bg-slate-50/70", className)} {...rest} />;
}

export function TableHead(props: ComponentPropsWithoutRef<"th">) {
  const { className, ...rest } = props;
  return <th className={cn("h-11 px-4 text-left align-middle text-[11px] font-semibold uppercase tracking-wide text-slate-500", className)} {...rest} />;
}

export function TableCell(props: ComponentPropsWithoutRef<"td">) {
  const { className, ...rest } = props;
  return <td className={cn("px-4 py-3 align-middle", className)} {...rest} />;
}
