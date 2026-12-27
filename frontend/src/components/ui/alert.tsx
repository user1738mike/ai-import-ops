import { AlertTriangle, CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "../../lib/utils";

type AlertTone = "error" | "info" | "success" | "warning";

const tones: Record<AlertTone, string> = {
  error: "border-red-300 bg-red-50 text-red-900",
  info: "border-stone-200 bg-stone-50 text-stone-700",
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
};

const icons: Record<AlertTone, typeof Info> = {
  error: AlertTriangle,
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
};

interface AlertProps extends HTMLAttributes<HTMLDivElement> {
  tone?: AlertTone;
  title?: string;
  action?: ReactNode;
}

export function Alert({ tone = "info", title, action, className, children, ...props }: AlertProps) {
  const Icon = icons[tone];
  return (
    <div
      className={cn("flex items-start gap-2.5 rounded-md border px-3 py-2.5 text-[13px]", tones[tone], className)}
      role={tone === "error" ? "alert" : "status"}
      {...props}
    >
      <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        <div className={cn(title && "mt-0.5", "break-words")}>{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
