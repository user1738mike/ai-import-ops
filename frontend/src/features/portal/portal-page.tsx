import {
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  FileQuestion,
  Loader2,
  MessageSquare,
  Paperclip,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { ApiError, askPortalQuestion, getPortal, uploadToPortal } from "../../lib/api";
import type { DocumentType, PortalPayload } from "../../lib/types";
import { cn, formatTimestamp } from "../../lib/utils";

/**
 * Screen D — the client portal.
 *
 * This is the only screen an outsider sees, so it stands on its own: it carries
 * its own branding, its own three states, and no terminal chrome. Everything it
 * shows was chosen server-side for a client's eyes; nothing here filters.
 */
export function PortalPage() {
  const { token = "" } = useParams();
  const { pushToast } = useToast();
  const [payload, setPayload] = useState<PortalPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ title: string; message: string; retryable: boolean } | null>(
    null,
  );
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!token) {
      setFailure({ title: "No link", message: "This address has no portal token.", retryable: false });
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    getPortal(token, controller.signal)
      .then((result) => {
        setPayload(result);
        setFailure(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        const status = requestError instanceof ApiError ? requestError.status : 0;
        if (status === 410) {
          setFailure({
            title: "This link has been withdrawn",
            message:
              "Your clearing agent withdrew this link. Ask them for a new one — the shipment itself is unaffected.",
            retryable: false,
          });
        } else if (status === 404) {
          setFailure({
            title: "We could not find this shipment link",
            message:
              "The address may be incomplete. Check the link your agent sent, or ask them to share it again.",
            retryable: false,
          });
        } else {
          setFailure({
            title: "The page did not load",
            message:
              requestError instanceof Error
                ? requestError.message
                : "The request failed before it reached us.",
            retryable: true,
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [token, nonce]);

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-5 py-3">
          <span className="grid size-8 place-items-center rounded-md bg-indigo-600 text-[13px] font-semibold text-white">
            {payload ? payload.agency.name.slice(0, 1).toUpperCase() : "·"}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold">
              {payload ? payload.agency.name : "Client portal"}
            </p>
            <p className="text-[11px] text-stone-500">
              {payload
                ? `Shipment ${payload.shipment.reference} · read-only`
                : "Your shipment, as your agent sees it"}
            </p>
          </div>
          {payload ? (
            <span className="ml-auto flex items-center gap-1.5 text-[11px] text-stone-500">
              <ShieldCheck aria-hidden="true" className="size-3.5" />
              Shared by your clearing agent
            </span>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-5 py-6">
        {loading && !payload ? (
          <div className="flex items-center gap-2 py-16 text-[13px] text-stone-500" role="status">
            <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
            Opening your shipment…
          </div>
        ) : null}

        {!loading && failure ? (
          <section className="rounded-lg border border-stone-200 bg-white p-6">
            <h1 className="text-[15px] font-semibold">{failure.title}</h1>
            <p className="mt-1 text-[13px] leading-relaxed text-stone-600">{failure.message}</p>
            {failure.retryable ? (
              <Button className="mt-3" onClick={reload} size="small">
                Try again
              </Button>
            ) : null}
          </section>
        ) : null}

        {payload ? (
          <PortalSections payload={payload} token={token} onChanged={reload} notify={pushToast} />
        ) : null}

        {payload ? (
          <p className="pb-6 text-center text-[11px] text-stone-400">
            This page is read-only and shared by {payload.agency.name}. Figures come from your
            agent&apos;s own records.
          </p>
        ) : null}
      </main>
    </div>
  );
}

function PortalSections({
  payload,
  token,
  onChanged,
  notify,
}: {
  payload: PortalPayload;
  token: string;
  onChanged: () => void;
  notify: (toast: { title: string; description?: string; tone?: "success" | "error" }) => void;
}) {
  return (
    <>
      <ShipmentCard payload={payload} />
      <StageCard payload={payload} />
      <BlockersCard payload={payload} />
      <UploadCard payload={payload} token={token} onUploaded={onChanged} notify={notify} />
      <CostCard payload={payload} />
      <TrailCard payload={payload} />
      <QuestionCard payload={payload} token={token} onAsked={onChanged} notify={notify} />
    </>
  );
}

function Card({
  title,
  description,
  aside,
  children,
}: {
  title: string;
  description?: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-stone-200 bg-white">
      <header className="flex items-start gap-2 border-b border-stone-100 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-stone-900">{title}</h2>
          {description ? <p className="mt-0.5 text-[11px] text-stone-500">{description}</p> : null}
        </div>
        {aside ? <div className="ml-auto shrink-0">{aside}</div> : null}
      </header>
      <div className="px-4 py-3">{children}</div>
    </section>
  );
}

function ShipmentCard({ payload }: { payload: PortalPayload }) {
  const { shipment } = payload;
  return (
    <Card title="Your shipment" description="What your agent has on file.">
      <dl className="grid grid-cols-2 gap-3 text-[12px] sm:grid-cols-4">
        <div>
          <dt className="text-stone-500">Reference</dt>
          <dd className="mt-0.5">
            <Mono className="text-[12px] font-semibold">{shipment.reference}</Mono>
          </dd>
        </div>
        <div>
          <dt className="text-stone-500">Importer</dt>
          <dd className="mt-0.5 font-medium">{shipment.importer_name}</dd>
        </div>
        <div>
          <dt className="text-stone-500">Mode</dt>
          <dd className="mt-0.5">{shipment.transport_mode_label}</dd>
        </div>
        <div>
          <dt className="text-stone-500">Arrives at</dt>
          <dd className="mt-0.5">{shipment.port_of_discharge || "Not recorded"}</dd>
        </div>
        <div>
          <dt className="text-stone-500">B/L or AWB</dt>
          <dd className="mt-0.5">
            <Mono className="text-[11px]">{shipment.bill_or_awb_number || "Not recorded"}</Mono>
          </dd>
        </div>
        <div>
          <dt className="text-stone-500">Incoterm</dt>
          <dd className="mt-0.5">{shipment.incoterm || "Not recorded"}</dd>
        </div>
        <div>
          <dt className="text-stone-500">Arrival date</dt>
          <dd className="mt-0.5">
            {shipment.ata_date ? formatTimestamp(shipment.ata_date) : "Not recorded"}
          </dd>
        </div>
      </dl>
    </Card>
  );
}

function StageCard({ payload }: { payload: PortalPayload }) {
  return (
    <Card
      aside={<StatusPill tone="indigo">{payload.stage.label}</StatusPill>}
      description={`Step ${payload.stage.index + 1} of ${payload.stage.total}.`}
      title="Where your clearance has reached"
    >
      <ol aria-label="Clearance progress" className="flex items-stretch gap-1">
        {payload.stage.steps.map((step) => (
          <li className="min-w-0 flex-1" key={step.value}>
            <div
              aria-current={step.state === "current" ? "step" : undefined}
              className={cn(
                "h-1.5 rounded-full",
                step.state === "done" && "bg-emerald-500",
                step.state === "current" && "bg-indigo-600",
                step.state === "upcoming" && "bg-stone-200",
              )}
            />
            <p
              className={cn(
                "mt-1.5 truncate text-[10px] leading-tight",
                step.state === "upcoming" ? "text-stone-400" : "text-stone-700",
                step.state === "current" && "font-semibold",
              )}
              title={step.label}
            >
              {step.label}
            </p>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[11px] text-stone-500">
        {payload.stage.index + 1 === payload.stage.total
          ? "Cleared and delivered."
          : "Your agent moves this along as each step is completed."}
      </p>
    </Card>
  );
}

function BlockersCard({ payload }: { payload: PortalPayload }) {
  return (
    <Card
      description="In plain English, one line per thing that is holding your goods."
      title="What is blocking clearance"
    >
      {payload.blockers.length === 0 ? (
        <Alert tone="success" title="Nothing is blocking clearance">
          Your documents are in order as far as your agent can see.
        </Alert>
      ) : (
        <ul className="space-y-2">
          {payload.blockers.map((blocker) => (
            <li className="flex items-start gap-2 text-[13px] leading-relaxed" key={blocker.code}>
              <Clock3 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
              <span>{blocker.sentence}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const PORTAL_UPLOAD_ID = "portal-upload-file";

function UploadCard({
  payload,
  token,
  onUploaded,
  notify,
}: {
  payload: PortalPayload;
  token: string;
  onUploaded: () => void;
  notify: (toast: { title: string; description?: string; tone?: "success" | "error" }) => void;
}) {
  const defaultType = payload.upload_options[0]?.document_type ?? "commercial_invoice";
  const [documentType, setDocumentType] = useState<DocumentType>(defaultType);
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDocumentType(payload.upload_options[0]?.document_type ?? "commercial_invoice");
  }, [payload.upload_options]);

  async function submit() {
    if (!file || sending) return;
    setSending(true);
    setError(null);
    try {
      const uploaded = await uploadToPortal(token, { document_type: documentType, file });
      notify({
        title: `${uploaded.label} sent`,
        description: "Your agent will see it in this shipment's document queue.",
      });
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
      onUploaded();
    } catch (requestError) {
      const message =
        requestError instanceof Error ? requestError.message : "The upload did not go through.";
      setError(message);
      notify({ title: "Upload failed", description: message, tone: "error" });
    } finally {
      setSending(false);
    }
  }

  return (
    <Card
      description="Send the missing paperwork straight to your agent. PDF only."
      title="Upload a missing document"
    >
      <div className="space-y-3">
        {payload.missing_documents.length > 0 ? (
          <ul className="space-y-1">
            {payload.missing_documents.map((item) => (
              <li className="flex items-center gap-2 text-[12px] text-stone-700" key={item.document_type}>
                <FileQuestion aria-hidden="true" className="size-3.5 text-amber-600" />
                {item.label}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12px] text-stone-500">
            Nothing is outstanding. You can still send a corrected document if one is wrong.
          </p>
        )}

        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <label className="text-[11px] font-medium text-stone-600">
            What are you sending?
            <select
              className="mt-1 block h-8 w-full rounded-md border border-stone-300 bg-white px-2 text-[12px] text-stone-900"
              onChange={(event) => setDocumentType(event.target.value as DocumentType)}
              value={documentType}
            >
              {payload.upload_options.map((option) => (
                <option key={option.document_type} value={option.document_type}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px] font-medium text-stone-600" htmlFor={PORTAL_UPLOAD_ID}>
            PDF file
            <input
              accept="application/pdf,.pdf"
              className="mt-1 block h-8 w-full rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] file:mr-2 file:rounded file:border-0 file:bg-stone-100 file:px-2 file:py-0.5 file:text-[11px]"
              id={PORTAL_UPLOAD_ID}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              ref={inputRef}
              type="file"
            />
          </label>
          <Button disabled={!file || sending} onClick={() => void submit()} size="small">
            {sending ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <Upload aria-hidden="true" />
            )}
            {sending ? "Sending…" : "Send document"}
          </Button>
        </div>

        {file ? (
          <p className="flex items-center gap-1.5 text-[11px] text-stone-500">
            <Paperclip aria-hidden="true" className="size-3" />
            {file.name}
          </p>
        ) : null}
        {error ? (
          <Alert tone="error" title="That upload did not go through">
            {error}
          </Alert>
        ) : null}
      </div>
    </Card>
  );
}

function CostCard({ payload }: { payload: PortalPayload }) {
  const cost = payload.landed_cost;
  return (
    <Card
      description="Read-only. Your agent prepared these figures from their own valuation."
      title="Landed cost breakdown"
    >
      {cost === null ? (
        <p className="text-[12px] text-stone-500">
          Your agent has not prepared a cost estimate for this shipment yet.
        </p>
      ) : (
        <div className="space-y-3">
          <table className="w-full text-[12px]">
            <caption className="sr-only">
              Landed cost figures in {cost.currency}
            </caption>
            <tbody>
              {cost.figures.map((figure) => (
                <tr
                  className={cn(
                    "border-b border-stone-100 last:border-0",
                    figure.key === "total" && "font-semibold",
                  )}
                  key={figure.key}
                >
                  <th className="py-1 pr-3 text-left font-normal text-stone-600" scope="row">
                    {figure.label}
                  </th>
                  <td className="py-1 text-right">
                    <Mono className="text-[12px] tabular-nums">
                      {cost.currency} {figure.amount}
                    </Mono>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {cost.charges.length > 0 ? (
            <div>
              <p className="text-[11px] font-semibold text-stone-700">Clearing charges</p>
              <ul className="mt-1 space-y-1">
                {cost.charges.map((charge) => (
                  <li
                    className="flex items-center justify-between text-[12px] text-stone-700"
                    key={`${charge.description}-${charge.amount}`}
                  >
                    <span>{charge.description}</span>
                    <Mono className="tabular-nums">
                      {charge.currency} {charge.amount}
                    </Mono>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <p className="text-[11px] text-stone-500">
            {cost.note}
            {cost.computed_at ? ` Calculated ${formatTimestamp(cost.computed_at)}.` : ""}
          </p>
        </div>
      )}
    </Card>
  );
}

function TrailCard({ payload }: { payload: PortalPayload }) {
  return (
    <Card description="What has happened so far, in order." title="Audit trail">
      {payload.audit_trail.length === 0 ? (
        <p className="text-[12px] text-stone-500">Nothing has been recorded yet.</p>
      ) : (
        <ol className="space-y-2">
          {payload.audit_trail.map((entry) => (
            <li className="flex items-start gap-2" key={`${entry.stage}-${entry.occurred_at}`}>
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
              <div>
                <p className="text-[12px] text-stone-800">{entry.sentence}</p>
                <p className="text-[10px] text-stone-500">{formatTimestamp(entry.occurred_at)}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function QuestionCard({
  payload,
  token,
  onAsked,
  notify,
}: {
  payload: PortalPayload;
  token: string;
  onAsked: () => void;
  notify: (toast: { title: string; description?: string; tone?: "success" | "error" }) => void;
}) {
  const [body, setBody] = useState("");
  const [name, setName] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const trimmed = body.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    try {
      await askPortalQuestion(token, { body: trimmed, asked_by_name: name.trim() });
      notify({ title: "Question sent", description: "Your agent will reply on this page." });
      setBody("");
      onAsked();
    } catch (requestError) {
      const message =
        requestError instanceof Error ? requestError.message : "The question did not send.";
      setError(message);
      notify({ title: "Question not sent", description: message, tone: "error" });
    } finally {
      setSending(false);
    }
  }

  return (
    <Card description="Your agent replies here, on this page." title="Ask your agent a question">
      <div className="space-y-2">
        <textarea
          aria-label="Your question"
          className="block min-h-20 w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-[12px] text-stone-900"
          onChange={(event) => setBody(event.target.value)}
          placeholder="For example: when will the goods be released?"
          value={body}
        />
        <div className="flex items-center gap-2">
          <input
            aria-label="Your name"
            className="h-8 w-40 rounded-md border border-stone-300 bg-white px-2 text-[12px]"
            onChange={(event) => setName(event.target.value)}
            placeholder="Your name (optional)"
            value={name}
          />
          <Button
            className="ml-auto"
            disabled={!body.trim() || sending}
            onClick={() => void submit()}
            size="small"
          >
            {sending ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <MessageSquare aria-hidden="true" />
            )}
            {sending ? "Sending…" : "Ask"}
          </Button>
        </div>
        {error ? <Alert tone="error">{error}</Alert> : null}

        {payload.questions.length > 0 ? (
          <div className="border-t border-stone-100 pt-2">
            <p className="text-[11px] font-semibold text-stone-700">Your questions</p>
            <ul className="mt-1 space-y-2">
              {payload.questions.map((question) => (
                <li className="text-[12px]" key={`${question.created_at}-${question.body}`}>
                  <p className="text-stone-800">
                    {question.body}
                    {question.asked_by_name ? (
                      <span className="text-stone-400"> · {question.asked_by_name}</span>
                    ) : null}
                  </p>
                  <p className="flex items-center gap-1 text-[10px] text-stone-500">
                    {question.answered_at ? (
                      <>
                        <ArrowUpRight aria-hidden="true" className="size-3 text-emerald-600" />
                        Answered {formatTimestamp(question.answered_at)}
                      </>
                    ) : (
                      <>
                        <Clock3 aria-hidden="true" className="size-3" />
                        Sent {formatTimestamp(question.created_at)} · awaiting reply
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
