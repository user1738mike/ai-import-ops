import { Loader2, Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { Mono } from "../../components/data/mono";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { DateField } from "../../components/ui/date-field";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { NumberInput } from "../../components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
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

function FormSection({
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
    <Card className="overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-stone-200 px-4 py-2.5">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            {title}
          </h2>
          {description ? (
            <p className="mt-0.5 max-w-2xl text-[11px] text-stone-500">{description}</p>
          ) : null}
        </div>
        {action}
      </header>
      <div className="p-3">{children}</div>
    </Card>
  );
}

function Field({
  label,
  htmlFor,
  children,
  hint,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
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

      <FormSection
        description="Currency of the invoice, the freight actually charged, and this cycle's rate from the source."
        title="Invoice basis"
      >
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <Field label="Invoice currency">
            <Select
              onValueChange={(value) => onChange({ ...draft, currency: value })}
              value={draft.currency}
            >
              <SelectTrigger aria-label="Invoice currency">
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
              <SelectTrigger aria-label="Incoterm">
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
            <NumberInput
              aria-label="Freight amount"
              decimals={2}
              onValueChange={(value) => onChange({ ...draft, freight: value })}
              placeholder="0.00"
              value={draft.freight}
            />
          </Field>
          <Field label="Insurance">
            <NumberInput
              aria-label="Insurance amount"
              decimals={2}
              onValueChange={(value) => onChange({ ...draft, insurance: value })}
              placeholder="0.00"
              value={draft.insurance}
            />
          </Field>
          <Field
            hint={fxMissing ? "Required before KES taxes can be stated." : undefined}
            label="Exchange rate (to KES)"
          >
            <NumberInput
              aria-invalid={fxMissing}
              aria-label="Exchange rate to KES"
              className="text-left"
              decimals={6}
              onValueChange={(value) => onChange({ ...draft, exchange_rate: value })}
              placeholder="e.g. 129.500000"
              value={draft.exchange_rate}
            />
          </Field>
          <Field label="Rate source">
            <Input
              aria-label="Rate source"
              onChange={(event) => onChange({ ...draft, rate_source: event.currentTarget.value })}
              placeholder="CBK / bank deal"
              value={draft.rate_source}
            />
          </Field>
          <Field label="Rate date">
            <DateField
              ariaLabel="Rate date"
              onChange={(value) => onChange({ ...draft, rate_date: value })}
              placeholder="Select rate date"
              value={draft.rate_date}
            />
          </Field>
          <div className="flex items-end">
            <p className="text-[10px] leading-snug text-stone-500">{rateHint}</p>
          </div>
        </div>
      </FormSection>

      <FormSection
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
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-40">HS code</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="w-20 text-right">Qty</TableHead>
              <TableHead className="w-16">Unit</TableHead>
              <TableHead className="w-24 text-right">Unit price</TableHead>
              <TableHead className="w-20 text-right">Duty %</TableHead>
              <TableHead className="w-20 text-right">Excise %</TableHead>
              <TableHead className="w-28">Excise</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {draft.lines.map((line, index) => (
              <TableRow className="hover:bg-transparent" key={index}>
                <TableCell className="py-1">
                  <HsCodeCombobox
                    ariaLabel={`HS code for line ${index + 1}`}
                    onSelect={(entry) => applyTariff(index, entry)}
                    value={line.hs_code}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <Input
                    aria-label={`Description for line ${index + 1}`}
                    onChange={(event) =>
                      patchLine(index, { description: event.currentTarget.value })
                    }
                    placeholder="Switchboard panel"
                    value={line.description}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <NumberInput
                    aria-label={`Quantity for line ${index + 1}`}
                    decimals={3}
                    onValueChange={(value) => patchLine(index, { quantity: value })}
                    value={line.quantity}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <Input
                    aria-label={`Unit for line ${index + 1}`}
                    onChange={(event) => patchLine(index, { unit: event.currentTarget.value })}
                    value={line.unit}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <NumberInput
                    aria-label={`Unit price for line ${index + 1}`}
                    decimals={4}
                    onValueChange={(value) => patchLine(index, { unit_price: value })}
                    value={line.unit_price}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <NumberInput
                    aria-label={`Duty percent for line ${index + 1}`}
                    decimals={2}
                    onValueChange={(value) => patchLine(index, { duty_rate: value })}
                    placeholder="—"
                    value={line.duty_rate}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <NumberInput
                    aria-label={`Excise percent for line ${index + 1}`}
                    decimals={2}
                    disabled={line.non_excisable}
                    onValueChange={(value) => patchLine(index, { excise_rate: value })}
                    placeholder="—"
                    value={line.excise_rate}
                  />
                </TableCell>
                <TableCell className="py-1">
                  <Button
                    aria-pressed={line.non_excisable}
                    className="w-full"
                    onClick={() => patchLine(index, { non_excisable: !line.non_excisable })}
                    size="xs"
                    variant={line.non_excisable ? "subtle" : "outline"}
                  >
                    {line.non_excisable ? "Exempt" : "Exciseable"}
                  </Button>
                </TableCell>
                <TableCell className="py-1">
                  <Button
                    aria-label={`Remove line ${index + 1}`}
                    disabled={draft.lines.length === 1}
                    onClick={() =>
                      onChange({
                        ...draft,
                        lines: draft.lines.filter((_, position) => position !== index),
                      })
                    }
                    size="icon-xs"
                    variant="ghost"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-2 flex items-center gap-1.5 text-[10px] text-stone-500">
          <Mono className="text-[10px]">HS6</Mono>
          The nomenclature is the vendored WCO dataset; rates come from the EAC CET configured in
          the workspace, never from a prompt.
        </p>
      </FormSection>

      <FormSection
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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Description</TableHead>
                <TableHead className="w-24">Currency</TableHead>
                <TableHead className="w-40 text-right">Amount</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {draft.clearing_charges.map((charge, index) => (
                <TableRow className="hover:bg-transparent" key={index}>
                  <TableCell className="py-1">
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
                  </TableCell>
                  <TableCell className="py-1">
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
                  </TableCell>
                  <TableCell className="py-1">
                    <NumberInput
                      aria-label={`Clearing charge amount ${index + 1}`}
                      decimals={2}
                      onValueChange={(value) =>
                        onChange({
                          ...draft,
                          clearing_charges: draft.clearing_charges.map((item, position) =>
                            position === index ? { ...item, amount: value } : item,
                          ),
                        })
                      }
                      placeholder="0.00"
                      value={charge.amount}
                    />
                  </TableCell>
                  <TableCell className="py-1">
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
                      size="icon-xs"
                      variant="ghost"
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </FormSection>

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || disabled} type="submit">
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
          {submitLabel}
        </Button>
        <p className="max-w-xl text-[10px] leading-snug text-stone-500">
          The engine is deterministic: duty, excise, IDF (2.5% of CIF, floor KES 5,000), RDL
          (2.0% of CIF) and VAT (16%) are computed from the configured rules.
        </p>
        {footer}
      </div>
    </form>
  );
}
