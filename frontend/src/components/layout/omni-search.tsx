import { Loader2, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { getShipmentPage } from "../../lib/api";
import type { Shipment } from "../../lib/types";
import { Button } from "../ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

const DEBOUNCE_MS = 250;

/** Debounced search over the control-tower list; one request per settled term. */
export function OmniSearch() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<Shipment[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    const trimmed = term.trim();
    if (!trimmed) {
      setResults([]);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      getShipmentPage({ search: trimmed, page_size: 10 }, controller.signal)
        .then((response) => {
          setResults(response.results);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (controller.signal.aborted) return;
          setResults([]);
          setError(
            requestError instanceof Error ? requestError.message : "Search failed.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, term]);

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Search shipments"
          className="w-64 justify-start gap-2 font-normal text-slate-400"
          ref={triggerRef}
          variant="outline"
        >
          <Search aria-hidden="true" />
          <span className="flex-1 text-left">Search shipments…</span>
          <kbd className="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-[10px] text-slate-500">
            Ctrl K
          </kbd>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[380px] p-0">
        <Command shouldFilter={false}>
          <div className="flex items-center gap-1 border-b border-slate-200 px-2">
            <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <CommandInput
              autoFocus
              onValueChange={setTerm}
              placeholder="Reference, B/L, invoice, container, importer"
              value={term}
            />
            {loading ? (
              <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-slate-400" />
            ) : null}
          </div>
          <CommandList>
            {error ? (
              <p className="px-2.5 py-3 text-[12px] text-red-700" role="alert">
                {error}
              </p>
            ) : null}
            {!error && term.trim() && !loading && results.length === 0 ? (
              <CommandEmpty>No shipment matches “{term.trim()}”.</CommandEmpty>
            ) : null}
            {!term.trim() ? (
              <p className="px-2.5 py-6 text-center text-[12px] text-slate-500">
                Every field the register holds is searchable, including extracted document
                values.
              </p>
            ) : null}
            {results.length > 0 ? (
              <CommandGroup heading={`${results.length} matching shipments`}>
                {results.map((shipment) => (
                  <CommandItem
                    key={shipment.id}
                    onSelect={() => {
                      setOpen(false);
                      setTerm("");
                      navigate(`/shipments/${shipment.id}/verify`);
                    }}
                    value={shipment.reference}
                  >
                    <span className="font-mono text-[11px] text-slate-500">{shipment.reference}</span>
                    <span className="min-w-0 flex-1 truncate">{shipment.importer_name}</span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {shipment.bill_or_awb_number || "—"}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
