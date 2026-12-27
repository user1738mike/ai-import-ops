import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { DayPicker } from "react-day-picker";
import "react-day-picker/dist/style.css";

import { cn } from "../../lib/utils";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

function parseIsoDate(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day] = match;
  return new Date(Number(year), Number(month) - 1, Number(day));
}

function toIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function displayDate(value: string): string {
  const parsed = parseIsoDate(value);
  if (!parsed) return "";
  return new Intl.DateTimeFormat("en-KE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

interface DateFieldProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

/** A precise calendar picker: the value it emits is always `YYYY-MM-DD`. */
export function DateField({
  id,
  value,
  onChange,
  placeholder = "Select a date",
  ariaLabel,
  disabled = false,
  className,
}: DateFieldProps) {
  const [open, setOpen] = useState(false);
  const selected = parseIsoDate(value);

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={ariaLabel}
          className={cn(
            "h-8 w-full justify-start gap-2 px-2.5 font-normal",
            !value && "text-stone-400",
            className,
          )}
          disabled={disabled}
          id={id}
          variant="outline"
        >
          <CalendarDays aria-hidden="true" className="text-stone-400" />
          <span className={cn("font-mono text-[12px] tabular-nums", value && "text-stone-900")}>
            {value ? displayDate(value) : placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <DayPicker
          classNames={{
            months: "flex flex-col",
            month: "space-y-2",
            caption: "flex items-center justify-between px-1 pb-1",
            caption_label: "text-[12px] font-semibold text-stone-800",
            nav: "flex items-center gap-1",
            nav_button:
              "inline-flex size-7 items-center justify-center rounded-md border border-stone-200 bg-white text-stone-600 hover:bg-stone-50",
            nav_button_previous: "order-first",
            table: "w-full border-collapse",
            head_row: "flex",
            head_cell:
              "w-8 text-[10px] font-semibold uppercase tracking-wider text-stone-400",
            row: "mt-1 flex w-full",
            cell: "p-0",
            day: "size-8 rounded-md text-center text-[12px] font-mono tabular-nums text-stone-700 hover:bg-stone-100",
            day_selected: "bg-indigo-600 text-white hover:bg-indigo-600",
            day_today: "border border-indigo-200",
            day_outside: "text-stone-300",
            day_disabled: "text-stone-300",
          }}
          disabled={disabled}
          mode="single"
          onSelect={(date) => {
            if (!date) return;
            onChange(toIsoDate(date));
            setOpen(false);
          }}
          selected={selected}
          showOutsideDays
        />
        <div className="mt-1 flex items-center justify-between border-t border-stone-100 pt-2">
          <Button
            onClick={() => {
              onChange("");
              setOpen(false);
            }}
            size="xs"
            variant="ghost"
          >
            Clear
          </Button>
          <Button
            onClick={() => {
              onChange(toIsoDate(new Date()));
              setOpen(false);
            }}
            size="xs"
            variant="ghost"
          >
            Today
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
