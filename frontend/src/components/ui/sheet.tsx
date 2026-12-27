import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "./button";

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: "default" | "wide";
}

/** A right-hand drawer for work that should not leave the current screen. */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = "default",
}: SheetProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-stone-900/30 backdrop-blur-[1px]" />
        <Dialog.Content
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-stone-200 bg-white shadow-xl outline-none",
            width === "wide" ? "max-w-[620px]" : "max-w-[480px]",
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-stone-200 px-4 py-3">
            <div>
              <Dialog.Title className="text-[13px] font-semibold text-stone-900">
                {title}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-[13px] text-stone-500">
                {description}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button aria-label="Close drawer" size="icon" variant="ghost">
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
          {footer ? (
            <div className="flex items-center justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              {footer}
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
