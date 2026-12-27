import { Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Mono } from "../../components/data/mono";
import { Button } from "../../components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { searchTariffs } from "../../lib/api";
import type { TariffEntry } from "../../lib/types";
import { percent } from "./valuation-draft";

const DEBOUNCE_MS = 250;

/** HS code lookup against the vendored WCO nomenclature, rates from CET config. */
export function HsCodeCombobox({
  value,
  onSelect,
  ariaLabel,
  id,
}: {
  value: string;
  onSelect: (entry: TariffEntry) => void;
  ariaLabel: string;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TariffEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    if (term.length < 2) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      searchTariffs(term, controller.signal)
        .then((response) => {
          setResults(response.results);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (controller.signal.aborted) return;
          setError(
            requestError instanceof Error ? requestError.message : "Tariff lookup failed.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, query]);

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={ariaLabel}
          className="h-8 w-full justify-between px-2 font-mono text-[12px] font-normal"
          id={id}
          role="combobox"
          variant="outline"
        >
          <span className={value ? "text-stone-900" : "text-stone-400"}>
            {value || "Search HS code"}
          </span>
          <ChevronsUpDown aria-hidden="true" className="h-3.5 w-3.5 text-stone-400" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[26rem] p-0">
        <Command shouldFilter={false}>
          <CommandInput
            onValueChange={setQuery}
            placeholder="853710 or switchboard…"
            value={query}
          />
          <CommandList>
            {loading ? (
              <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-stone-500">
                <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                Searching the nomenclature…
              </div>
            ) : error ? (
              <p className="px-3 py-3 text-[12px] text-red-700">{error}</p>
            ) : query.trim().length < 2 ? (
              <p className="px-3 py-3 text-[12px] text-stone-500">
                Type at least two digits or words of the goods description.
              </p>
            ) : (
              <>
                <CommandEmpty>No HS6 heading matches that query.</CommandEmpty>
                <CommandGroup heading="WCO HS6 headings">
                  {results.map((entry) => (
                    <CommandItem
                      key={entry.hs_code}
                      onSelect={() => {
                        onSelect(entry);
                        setOpen(false);
                      }}
                      value={entry.hs_code}
                    >
                      <Check
                        aria-hidden="true"
                        className={entry.hs_code === value ? "opacity-100" : "opacity-0"}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Mono className="text-[11px] font-semibold">{entry.hs_code}</Mono>
                          <span className="text-[11px] text-stone-500">
                            {entry.duty_rate_configured
                              ? `duty ${percent(entry.duty_rate)}`
                              : "duty rate not configured"}
                            {entry.excise_rate ? ` · excise ${percent(entry.excise_rate)}` : ""}
                          </span>
                        </div>
                        <p className="truncate text-[12px] text-stone-700">{entry.description}</p>
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
