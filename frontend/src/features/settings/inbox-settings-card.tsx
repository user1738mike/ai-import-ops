import { ChevronDown, Loader2, Mail, Save, Server } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { CopyButton } from "../../components/data/copy-button";
import { Mono } from "../../components/data/mono";
import { LoadingState } from "../../components/data/states";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  getInboxSettings,
  testInboxSettingsConnection,
  updateInboxSettings,
} from "../../lib/api";
import type { InboxSettings } from "../../lib/types";
import { formatTimestamp } from "../../lib/utils";

const EMPTY_IMAP: {
  host: string;
  port: string;
  security_mode: "ssl" | "starttls" | "plain";
  username: string;
  password: string;
} = { host: "", port: "", security_mode: "ssl", username: "", password: "" };

/**
 * How this workspace receives email.
 *
 * Forwarding is the default and needs nothing but the address itself. IMAP sits
 * behind "Advanced" because it asks for a mailbox password, and the password is
 * write-only: the server reports whether one is set, never the value.
 */
export function InboxSettingsCard() {
  const [settings, setSettings] = useState<InboxSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_IMAP);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    getInboxSettings(controller.signal)
      .then((response) => {
        setSettings(response);
        setForm({
          host: response.imap.host,
          port: response.imap.port ? String(response.imap.port) : "",
          security_mode: response.imap.security_mode ?? "ssl",
          username: response.imap.username,
          password: "",
        });
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load the inbox settings.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => load(), [load]);

  async function save() {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await updateInboxSettings({
        mode: "imap",
        imap: {
          host: form.host.trim(),
          port: form.port.trim() ? Number(form.port) : null,
          security_mode: form.security_mode,
          username: form.username.trim(),
          ...(form.password ? { password: form.password } : {}),
        },
      });
      setSettings(response);
      setForm((current) => ({ ...current, password: "" }));
      setSaved(true);
    } catch (requestError) {
      setSaveError(
        requestError instanceof Error ? requestError.message : "Could not save the mailbox.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      const response = await testInboxSettingsConnection({
        imap: {
          host: form.host.trim(),
          port: form.port.trim() ? Number(form.port) : null,
          security_mode: form.security_mode,
          username: form.username.trim(),
          ...(form.password ? { password: form.password } : {}),
        },
      });
      setTestResult(response.message);
    } catch (requestError) {
      setTestError(
        requestError instanceof Error ? requestError.message : "Could not test the connection.",
      );
    } finally {
      setTesting(false);
    }
  }

  async function disconnect() {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      setSettings(await updateInboxSettings({ disconnect: true }));
      setForm((current) => ({ ...current, password: "" }));
    } catch (requestError) {
      setSaveError(
        requestError instanceof Error ? requestError.message : "Could not disconnect the mailbox.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="p-4 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
          <Mail aria-hidden="true" className="size-3.5 text-stone-400" />
          Inbox
        </p>
        {settings ? (
          <Mono className="text-[11px] text-stone-500">
            {settings.mode === "imap" ? "IMAP mailbox" : "Forwarding address"}
          </Mono>
        ) : null}
      </div>

      {loading && !settings ? (
        <LoadingState label="Reading the inbox settings…" />
      ) : error && !settings ? (
        <div className="mt-2">
          <Alert
            action={
              <Button onClick={() => void load()} size="xs" variant="outline">
                Retry Request
              </Button>
            }
            title="Inbox settings unavailable"
            tone="error"
          >
            {error}
          </Alert>
        </div>
      ) : settings ? (
        <div className="mt-2 space-y-3">
          <div>
            <h3 className="text-[12px] font-semibold text-stone-900">
              Forward Documents to Your Inbox
            </h3>
            <p className="mt-1 text-[12px] text-stone-600">
              Forward a packet — invoices, packing lists, the bill of lading — to this address and
              it lands in the Inbox, classified and matched.
            </p>
            <div className="mt-1.5 flex items-center gap-1.5 rounded-md border border-stone-200 bg-stone-50 px-2 py-1.5">
              <Mono className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[12px] text-stone-900">
                {settings.forward_address || "—"}
              </Mono>
              {settings.forward_address ? (
                <CopyButton label="forwarding address" value={settings.forward_address} />
              ) : null}
            </div>
            <div className="mt-2">
              <Button
                onClick={() => setShowInstructions((value) => !value)}
                size="xs"
                variant="outline"
              >
                View Setup Instructions
              </Button>
              {showInstructions ? (
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-[11px] leading-[1.5] text-stone-600">
                  <li>Copy this workspace&apos;s forwarding address above.</li>
                  <li>
                    In your mail client, create a rule or forwarding filter that forwards
                    messages with packet PDFs to this address.
                  </li>
                  <li>
                    Send one packet with the PDFs attached. It appears in the Inbox for
                    classification and shipment matching.
                  </li>
                  <li>
                    The sender address alone does not authorise anything — forwarded mail is
                    always reviewed before it is filed.
                  </li>
                </ol>
              ) : null}
            </div>
            <p className="mt-1 text-[11px] text-stone-400">
              Last message ingested:{" "}
              <Mono className="text-[11px] text-stone-600">
                {settings.last_ingested_at ? formatTimestamp(settings.last_ingested_at) : "—"}
              </Mono>
            </p>
          </div>

          <Collapsible onOpenChange={setOpen} open={open}>
            <CollapsibleTrigger asChild>
              <Button className="px-0 text-[11px] font-semibold" size="xs" variant="ghost">
                <ChevronDown
                  aria-hidden="true"
                  className={open ? "rotate-180 transition-transform" : "transition-transform"}
                />
                Connect Email Account Directly
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 space-y-2 rounded-md border border-stone-200 bg-stone-50 p-2.5">
                <p className="flex items-start gap-1.5 text-[11px] leading-[1.5] text-stone-600">
                  <Server aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-stone-400" />
                  <span>
                    The poller reads unread mail and never marks it read. Use an app password, not
                    your login password.
                  </span>
                </p>
                {saveError ? (
                  <Alert title="Mailbox not saved" tone="error">
                    {saveError}
                  </Alert>
                ) : null}
                {saved ? (
                  <p className="text-[11px] font-medium text-emerald-700" role="status">
                    Connection saved. The next poll reads unread messages.
                  </p>
                ) : null}
                {testError ? (
                  <Alert title="Connection test failed" tone="error">
                    {testError}
                  </Alert>
                ) : null}
                {testResult ? (
                  <p className="text-[11px] font-medium text-emerald-700" role="status">
                    {testResult}
                  </p>
                ) : null}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="imap-host">Host</Label>
                    <Input
                      className="font-mono text-[12px]"
                      id="imap-host"
                      onChange={(event) => setForm({ ...form, host: event.currentTarget.value })}
                      placeholder="imap.gmail.com"
                      value={form.host}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="imap-port">Port</Label>
                    <Input
                      className="font-mono text-[12px] tabular-nums"
                      id="imap-port"
                      inputMode="numeric"
                      onChange={(event) => setForm({ ...form, port: event.currentTarget.value })}
                      placeholder="993"
                      value={form.port}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="imap-security-mode">Security mode</Label>
                    <select
                      className="block h-8 w-full rounded-md border border-stone-300 bg-white px-2 text-[12px] text-stone-900"
                      id="imap-security-mode"
                      onChange={(event) =>
                        setForm({
                          ...form,
                          security_mode: event.currentTarget.value as "ssl" | "starttls" | "plain",
                        })
                      }
                      value={form.security_mode}
                    >
                      <option value="ssl">SSL/TLS</option>
                      <option value="starttls">STARTTLS</option>
                      <option value="plain">Plain (no encryption)</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="imap-username">Username</Label>
                    <Input
                      className="font-mono text-[12px]"
                      id="imap-username"
                      onChange={(event) =>
                        setForm({ ...form, username: event.currentTarget.value })
                      }
                      placeholder="docs@agency.co.ke"
                      value={form.username}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="imap-password">App password</Label>
                    <Input
                      autoComplete="new-password"
                      id="imap-password"
                      onChange={(event) =>
                        setForm({ ...form, password: event.currentTarget.value })
                      }
                      placeholder={settings.imap.password_set ? "•••••••• (saved)" : "Not set"}
                      type="password"
                      value={form.password}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={testing}
                    onClick={() => void testConnection()}
                    size="small"
                    variant="outline"
                  >
                    {testing ? (
                      <>
                        <Loader2 aria-hidden="true" className="animate-spin" />
                        Testing…
                      </>
                    ) : (
                      "Test Connection"
                    )}
                  </Button>
                  <Button disabled={saving} onClick={() => void save()} size="small">
                    {saving ? (
                      <>
                        <Loader2 aria-hidden="true" className="animate-spin" />
                        Saving…
                      </>
                    ) : (
                      <>
                        <Save aria-hidden="true" />
                        Save Connection
                      </>
                    )}
                  </Button>
                  {settings.mode === "imap" || settings.imap_configured ? (
                    <Button
                      disabled={saving}
                      onClick={() => void disconnect()}
                      size="small"
                      variant="outline"
                    >
                      Disconnect
                    </Button>
                  ) : null}
                  <Mono className="text-[10px] text-stone-500">
                    {settings.imap_configured ? "Mailbox configured" : "No mailbox saved yet"}
                  </Mono>
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      ) : null}
    </Card>
  );
}
