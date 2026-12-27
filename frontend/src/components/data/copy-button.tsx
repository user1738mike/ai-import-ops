import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

const FLASH_MS = 1500;

/** Copies a reference and flashes a green tick for a second and a half. */
export function CopyButton({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <Button
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
      className={cn("h-6 w-6 shrink-0", copied && "text-emerald-600", className)}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
      size="icon"
      variant="ghost"
    >
      {copied ? (
        <Check aria-hidden="true" className="h-3.5 w-3.5" />
      ) : (
        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
      )}
    </Button>
  );
}
