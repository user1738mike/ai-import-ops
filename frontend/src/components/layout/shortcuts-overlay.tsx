"use client";

import { SHORTCUT_BINDINGS, useShortcuts } from "../../lib/shortcuts-store";
import { Dialog, DialogContent } from "../ui/dialog";

/**
 * The "?" sheet. Read-only: it documents the queue's key map and the global
 * bindings. Escape closes (Radix), as does the "?" toggle in the store.
 */
export function ShortcutsOverlay() {
  const { open, setOpen } = useShortcuts();

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent
        className="w-[min(96vw,480px)]"
        description="The queue works without a mouse. Press ? again or Esc to close."
        title="Keyboard shortcuts"
      >
        <dl className="divide-y divide-stone-100">
          {SHORTCUT_BINDINGS.map((binding) => (
            <div className="flex items-center gap-3 px-4 py-2" key={binding.keys}>
              <dt className="w-24 shrink-0">
                <kbd className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 font-mono text-[11px] text-stone-700">
                  {binding.keys}
                </kbd>
              </dt>
              <dd className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="text-[12px] text-stone-700">{binding.action}</span>
                {binding.scope ? (
                  <span className="ml-auto shrink-0 text-[10px] tracking-wide text-stone-400 uppercase">
                    {binding.scope}
                  </span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
