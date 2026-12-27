import { Loader2, Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { Mono } from "../../components/data/mono";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import type { TariffEntry } from "../../lib/types";
import { HsCodeCombobox } from "./hs-code-combobox";
import {
  CURRENCIES,
  INCOTERMS,
  emptyLine,
  type DraftLine,
  type ValuationDraft,
} from "./valuation-draft";

interface ValuationFormProps {
  draft: ValuationDraft;
  onChange: (draft: ValuationDraft) => void;
  onSubmit: () => void;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  rateHint: string;
  footer?: ReactNode;
  disabled?: boolean;
}

function Card({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-md border border-stone-200 bg-white">
      <header className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            {title}
          </h2>
          {description ? (
            <p className="mt-0.5 text-[11px] text-stone-500">{description}</p>
          ) : null}
        </div>
        {action}
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {children}
      {hint ? <p className="text-[10px] leading-snug text-stone-500">{hint}</p> : null}
    </div>
  );
}

/** The one valuation form: invoice basis, HS lines, clearing charges. */
export function ValuationForm({
  draft,
  onChange,
  onSubmit,
  submitLabel,
  busy,
  error,
  rateHint,
  footer,
  disabled = false,
}: ValuationFormProps) {
  function patchLine(index: number, patch: Partial<DraftLine>) {
    onChange({
      ...draft,
      lines: draft.lines.map((line, position) =>
        position === index ? { ...line, ...patch } : line,
      ),
    });
  }

  function applyTariff(index: number, entry: TariffEntry) {
    patchLine(index, {
      hs_code: entry.hs_code,
      description: draft.lines[index]?.description || entry.description,
      duty_rate: entry.duty_rate ? `${Number((Number(entry.duty_rate) * 100).toFixed(4))}` : "",
      excise_rate: entry.excise_rate
        ? `${Number((Number(entry.excise_rate) * 100).toFixed(4))}`
        : draft.lines[index]?.excise_rate ?? "",
    });
  }

  const fxMissing = !draft.exchange_rate.trim();

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {error ? (
        <Alert title="Valuation not saved" tone="error">
          {error}
        </Alert>
      ) : null}

      <Card
        description="Currency of the invoice, the freight actually charged, and this cycle's rate from the source."
        title="Invoice basis"
      >
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <Field label="Invoice currency">
            <Select
              onValueChange={(value) => onChange({ ...draft, currency: value })}
              value={draft.currency}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((currency) => (
                  <SelectItem key={currency} value={currency}>
                    {currency}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Incoterm">
            <Select
              onValueChange={(value) => onChange({ ...draft, incoterm: value })}
              value={draft.incoterm}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INCOTERMS.map((incoterm) => (
                  <SelectItem key={incoterm} value={incoterm}>
                    {incoterm}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Freight">
            <Input
              className="font-mono text-[12px]"
              inputMode="decimal"
              onChange={(event) => onChange({ ...draft, freight: event.currentTarget.value })}
              placeholder="0.00"
              value={draft.freight}
            />
          </Field>
          <Field label="Insurance">
            <Input
              className="font-mono text-[12px]"
              inputMode="decimal"
              onChange={(event) => onChange({ ...draft, insurance: event.currentTarget.value })}
              placeholder="0.00"
              value={draft.insurance}
            />
          </Field>
          <Field
            hint={fxMissing ? "Required before KES taxes can be stated." : undefined}
            label="Exchange rate (to KES)"
          >
            <Input
              aria-invalid={fxMissing}
              className="font-mono text-[12px]"
              inputMode="decimal"
              onChange={(event) =>
                onChange({ ...draft, exchange_rate: event.currentTarget.value })
              }
              placeholder="e.g. 129.500000"
              value={draft.exchange_rate}
            />
          </Field>
          <Field label="Rate source">
            <Input
              onChange={(event) => onChange({ ...draft, rate_source: event.currentTarget.value })}
              placeholder="CBK / bank deal"
              value={draft.rate_source}
            />
          </Field>
          <Field label="Rate date">
            <Input
              className="font-mono text-[12px]"
              onChange={(event) => onChange({ ...draft, rate_date: event.currentTarget.value })}
              type="date"
              value={draft.rate_date}
            />
          </Field>
          <div className="flex items-end">
            <p className="text-[10px] leading-snug text-stone-500">{rateHint}</p>
          </div>
        </div>
      </Card>

      <Card
        action={
          <Button
            onClick={() => onChange({ ...draft, lines: [...draft.lines, emptyLine()] })}
            size="small"
            variant="outline"
          >
            <Plus aria-hidden="true" />
            Add line
          </Button>
        }
        description="Six-digit HS heading per line. Duty and excise come from the tariff configuration; type a rate only when the engine reports none."
        title="Invoice lines"
      >
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-y-1">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wider text-stone-500">
                <th className="w-40 px-1 font-semibold">HS code</th>
                <th className="px-1 font-semibold">Description</th>
                <th className="w-20 px-1 font-semibold">Qty</th>
                <th className="w-16 px-1 font-semibold">Unit</th>
                <th className="w-24 px-1 font-semibold">Unit price</th>
                <th className="w-16 px-1 font-semibold">Duty %</th>
                <th className="w-16 px-1 font-semibold">Excise %</th>
                <th className="w-24 px-1 font-semibold">Excise</th>
                <th className="w-8 px-1" />
              </tr>
            </thead>
            <tbody>
              {draft.lines.map((line, index) => (
                <tr key={index}>
                  <td className="px-1 align-top">
                    <HsCodeCombobox
                      ariaLabel={`HS code for line ${index + 1}`}
                      onSelect={(entry) => applyTariff(index, entry)}
                      value={line.hs_code}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Input
                      aria-label={`Description for line ${index + 1}`}
                      onChange={(event) =>
                        patchLine(index, { description: event.currentTarget.value })
                      }
                      placeholder="Switchboard panel"
                      value={line.description}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Input
                      aria-label={`Quantity for line ${index + 1}`}
                      className="font-mono text-[12px]"
                      inputMode="decimal"
                      onChange={(event) => patchLine(index, { quantity: event.currentTarget.value })}
                      value={line.quantity}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Input
                      aria-label={`Unit for line ${index + 1}`}
                      onChange={(event) => patchLine(index, { unit: event.currentTarget.value })}
                      value={line.unit}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Input
                      aria-label={`Unit price for line ${index + 1}`}
                      className="font-mono text-[12px]"
                      inputMode="decimal"
                      onChange={(event) =>
                        patchLine(index, { unit_price: event.currentTarget.value })
                      }
                      value={line.unit_price}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Input
                      aria-label={`Duty percent for line ${index + 1}`}
                      className="font-mono text-[12px]"
                      inputMode="decimal"
                      onChange={(event) =>
                        patchLine(index, { duty_rate: event.currentTarget.value })
                      }
                      placeholder="—"
                      value={line.duty_rate}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Input
                      aria-label={`Excise percent for line ${index + 1}`}
                      className="font-mono text-[12px]"
                      disabled={line.non_excisable}
                      inputMode="decimal"
                      onChange={(event) =>
                        patchLine(index, { excise_rate: event.currentTarget.value })
                      }
                      placeholder="—"
                      value={line.excise_rate}
                    />
                  </td>
                  <td className="px-1 align-top">
                    <Button
                      aria-pressed={line.non_excisable}
                      className="h-8 w-full text-[11px]"
                      onClick={() => patchLine(index, { non_excisable: !line.non_excisable })}
                      variant={line.non_excisable ? "subtle" : "outline"}
                    >
                      {line.non_excisable ? "Exempt" : "Exciseable"}
                    </Button>
                  </td>
                  <td className="px-1 align-top">
                    <Button
                      aria-label={`Remove line ${index + 1}`}
                      disabled={draft.lines.length === 1}
                      onClick={() =>
                        onChange({
                          ...draft,
                          lines: draft.lines.filter((_, position) => position !== index),
                        })
                      }
                      size="icon"
                      variant="ghost"
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 flex items-center gap-1.5 text-[10px] text-stone-500">
          <Mono className="text-[10px]">HS6</Mono>
          The nomenclature is the vendored WCO dataset; rates come from the EAC CET configured
          in the workspace, never from a prompt.
        </p>
      </Card>

      <Card
        action={
          <Button
            onClick={() =>
              onChange({
                ...draft,
                clearing_charges: [
                  ...draft.clearing_charges,
                  { description: "", currency: "KES", amount: "" },
                ],
              })
            }
            size="small"
            variant="outline"
          >
            <Plus aria-hidden="true" />
            Add charge
          </Button>
        }
        description="Clearing agent and haulage invoices you were actually billed."
        title="Clearing charges"
      >
        {draft.clearing_charges.length === 0 ? (
          <p className="text-[12px] text-stone-500">
            No clearing charge entered. Nothing is estimated on your behalf.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {draft.clearing_charges.map((charge, index) => (
              <li className="grid grid-cols-[1fr_6rem_8rem_2rem] gap-1.5" key={index}>
                <Input
                  aria-label={`Clearing charge description ${index + 1}`}
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      clearing_charges: draft.clearing_charges.map((item, position) =>
                        position === index
                          ? { ...item, description: event.currentTarget.value }
                          : item,
                      ),
                    })
                  }
                  placeholder="Clearing agent fee"
                  value={charge.description}
                />
                <Input
                  aria-label={`Clearing charge currency ${index + 1}`}
                  className="font-mono text-[12px] uppercase"
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      clearing_charges: draft.clearing_charges.map((item, position) =>
                        position === index
                          ? { ...item, currency: event.currentTarget.value.toUpperCase() }
                          : item,
                      ),
                    })
                  }
                  value={charge.currency}
                />
                <Input
                  aria-label={`Clearing charge amount ${index + 1}`}
                  className="font-mono text-[12px]"
                  inputMode="decimal"
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      clearing_charges: draft.clearing_charges.map((item, position) =>
                        position === index
                          ? { ...item, amount: event.currentTarget.value }
                          : item,
                      ),
                    })
                  }
                  placeholder="0.00"
                  value={charge.amount}
                />
                <Button
                  aria-label={`Remove clearing charge ${index + 1}`}
                  onClick={() =>
                    onChange({
                      ...draft,
                      clearing_charges: draft.clearing_charges.filter(
                        (_, position) => position !== index,
                      ),
                    })
                  }
                  size="icon"
                  variant="ghost"
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || disabled} type="submit">
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
          {submitLabel}
        </Button>
        <p className="text-[10px] text-stone-500">
          The engine is deterministic: duty, excise, IDF (2.5% of CIF, floor KES 5,000), RDL
          (2.0% of CIF) and VAT (16%) are computed from the configured rules.
        </p>
        {footer}
      </div>
    </form>
  );
}
