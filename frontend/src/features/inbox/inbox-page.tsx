import { Check, ChevronDown, FileText, Inbox, Loader2, Mail, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { CopyButton } from "../../components/data/copy-button";
import { Mono } from "../../components/data/mono";
import { StatusPill, type PillTone } from "../../components/data/status-pill";
import { EmptyState, ErrorState, LoadingState } from "../../components/data/states";
import { RouteBoundary, loadRoute } from "../../components/layout/route-boundary";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { useRegisterPageMeta } from "../../components/layout/page-meta";
import {
  attachInboxMessage,
  createShipmentFromInbox,
  dismissInboxMessage,
  reclassifyInboxAttachment,
} from "../../lib/api";
import { useInbox } from "../../lib/inbox-store";
import type { DocumentType, InboxAttachment, InboxMessage } from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";

const SourcePdf = lazy(() =>
  loadRoute(() => import("../../components/pdf/source-pdf"), "PDF viewer"),
);

const DOCUMENT_TYPES: DocumentType[] = [
  "commercial_invoice",
  "packing_list",
  "bill_of_lading",
  "airway_bill",
  "export_declaration",
  "certificate_of_origin",
  "insurance_certificate",
  "idf_permit",
  "freight_invoice",
];

/** Green above 0.8, amber to 0.5, red below — null is "not classified", not 0. */
export function confidenceBadge(confidence: number | null): { tone: PillTone; label: string } {
  if (confidence === null) return { tone: "neutral", label: "Not classified" };
  const percent = `${Math.round(confidence * 100)}%`;
  if (confidence > 0.8) return { tone: "emerald", label: percent };
  if (confidence >= 0.5) return { tone: "amber", label: percent };
  return { tone: "red", label: percent };
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

/**
 * The inbox: mail on the left, what it looks like it belongs to in the middle,
 * and the document itself on the right. Nothing here writes a shipment without
 * a clerk pressing something, and nothing renders a control the API cannot serve.
 */
export function InboxPage() {
  const navigate = useNavigate();
  const { messages, counts, loading, error, refresh } = useInbox();
  const [selectedMessageId, setSelectedMessageId] = useState<number | null>(null);
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useRegisterPageMeta({ reference: "Inbox" });

  const selectedMessage = useMemo<InboxMessage | null>(
    () => messages.find((message) => message.id === selectedMessageId) ?? messages[0] ?? null,
    [messages, selectedMessageId],
  );

  const selectedAttachment = useMemo<InboxAttachment | null>(() => {
    if (!selectedMessage) return null;
    const chosen = selectedMessage.attachments.find(
      (attachment) => attachment.id === selectedAttachmentId,
    );
    return chosen ?? selectedMessage.attachments[0] ?? null;
  }, [selectedAttachmentId, selectedMessage]);

  useEffect(() => {
    setActionError(null);
  }, [selectedMessage?.id]);

  async function run(action: () => Promise<void>) {
    setPending(true);
    setActionError(null);
    try {
      await action();
    } catch (requestError) {
      setActionError(
        requestError instanceof Error ? requestError.message : "The inbox action failed.",
      );
    } finally {
      setPending(false);
    }
  }

  async function createShipment(message: InboxMessage) {
    await run(async () => {
      const response = await createShipmentFromInbox(message.id);
      refresh();
      navigate(`/shipments/${response.shipment.id}/verify`);
    });
  }

  async function attach(message: InboxMessage, shipmentId: number) {
    await run(async () => {
      await attachInboxMessage(message.id, { shipment_id: shipmentId });
      refresh();
      navigate(`/shipments/${shipmentId}/verify`);
    });
  }

  async function dismiss(message: InboxMessage) {
    await run(async () => {
      await dismissInboxMessage(message.id);
      setSelectedMessageId(null);
      setSelectedAttachmentId(null);
      refresh();
    });
  }

  async function reclassify(attachment: InboxAttachment, documentType: DocumentType) {
    await run(async () => {
      await reclassifyInboxAttachment(attachment.id, documentType);
      refresh();
    });
  }

  // Documents sitting in messages that are still waiting, not a guess at how
  // many are unclassified — the server counts attachments, so the label says so.
  const waitingDocuments = counts.attachments;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="flex flex-wrap items-end justify-between gap-2 px-4 pb-2 pt-3">
        <div>
          <h1 className="flex items-center gap-1.5 text-[16px] font-semibold tracking-tight text-stone-900">
            <Inbox aria-hidden="true" className="size-4 text-indigo-600" />
            Inbox
          </h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Mail that arrived at the forwarding address or the connected mailbox, classified
            before you open it.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Mono className="text-[11px] tabular-nums text-stone-500">
            {counts.waiting} message{counts.waiting === 1 ? "" : "s"} · {waitingDocuments}{" "}
            document{waitingDocuments === 1 ? "" : "s"}
          </Mono>
          <Button disabled={loading} onClick={refresh} size="small" variant="outline">
            <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
            Refresh
          </Button>
        </div>
      </div>

      {actionError ? (
        <div className="px-4 pb-2">
          <Alert title="Inbox action failed" tone="error">
            {actionError}
          </Alert>
        </div>
      ) : null}

      {loading && !messages.length ? (
        <Card className="m-3">
          <LoadingState label="Reading the inbox…" />
        </Card>
      ) : error && !messages.length ? (
        <div className="px-3">
          <ErrorState
            message={error}
            onRetry={refresh}
            title="Inbox unavailable"
          />
        </div>
      ) : !messages.length ? (
        <EmptyState
          description="Forward a packet to this workspace's inbox address, or connect a mailbox in Settings. New documents land here with a suggested shipment."
          title="All caught up — 0 unassigned documents."
        />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 px-3 pb-3 xl:grid-cols-[minmax(300px,360px)_minmax(260px,320px)_minmax(320px,1fr)]">
          <section aria-label="Unassigned messages" className="min-h-0 overflow-y-auto">
            <ul className="space-y-2">
              {messages.map((message) => {
                const active = selectedMessage?.id === message.id;
                return (
                  <li key={message.id}>
                    <Card
                      className={[
                        "p-2.5 transition-colors",
                        active ? "border-indigo-300 ring-1 ring-indigo-200" : "",
                      ].join(" ")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
                          onClick={() => {
                            setSelectedMessageId(message.id);
                            setSelectedAttachmentId(message.attachments[0]?.id ?? null);
                          }}
                          type="button"
                        >
                          <span className="block truncate text-[13px] font-semibold text-stone-900">
                            {message.subject || "(no subject)"}
                          </span>
                          <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-stone-500">
                            <Mail aria-hidden="true" className="size-3 shrink-0" />
                            <span className="truncate font-mono">{message.from_email || "unknown sender"}</span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0 tabular-nums">
                              {formatTimestamp(message.received_at)}
                            </span>
                          </span>
                        </button>
                        <Button
                          aria-label={`Dismiss ${message.subject || "message"}`}
                          disabled={pending}
                          onClick={() => void dismiss(message)}
                          size="icon-sm"
                          variant="ghost"
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>

                      <ul className="mt-2 space-y-1">
                        {message.attachments.map((attachment) => {
                          const badge = confidenceBadge(attachment.classification_confidence);
                          const chosen = selectedAttachment?.id === attachment.id;
                          return (
                            <li
                              className={[
                                "flex items-center gap-1.5 rounded border px-1.5 py-1",
                                chosen
                                  ? "border-indigo-200 bg-indigo-50/60"
                                  : "border-stone-200 bg-white",
                              ].join(" ")}
                              key={attachment.id}
                            >
                              <button
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                                onClick={() => {
                                  setSelectedMessageId(message.id);
                                  setSelectedAttachmentId(attachment.id);
                                }}
                                type="button"
                              >
                                <FileText aria-hidden="true" className="size-3.5 shrink-0 text-stone-400" />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[11px] font-medium text-stone-800">
                                    {attachment.filename}
                                  </span>
                                  <span className="block truncate font-mono text-[10px] tabular-nums text-stone-500">
                                    {attachment.document_type_label} · {formatBytes(attachment.file_size)}
                                  </span>
                                </span>
                              </button>
                              <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                              {attachment.classification_confidence === null ||
                              attachment.classification_confidence < 0.8 ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      aria-label={`Reclassify ${attachment.filename}`}
                                      disabled={pending}
                                      size="xs"
                                      variant="ghost"
                                    >
                                      Reclassify
                                      <ChevronDown aria-hidden="true" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="w-56">
                                    <DropdownMenuLabel>Reclassify as…</DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    {DOCUMENT_TYPES.map((documentType) => (
                                      <DropdownMenuItem
                                        key={documentType}
                                        onSelect={() => void reclassify(attachment, documentType)}
                                      >
                                        {attachment.document_type === documentType ? (
                                          <Check aria-hidden="true" className="size-3.5 text-indigo-600" />
                                        ) : (
                                          <span className="size-3.5" />
                                        )}
                                        {documentTypeLabel(documentType)}
                                      </DropdownMenuItem>
                                    ))}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </Card>
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-label="Suggested shipment" className="min-h-0 overflow-y-auto">
            {selectedMessage ? (
              <Card className="p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Suggested shipment
                </p>
                {selectedMessage.suggested_match ? (
                  <>
                    <p className="mt-1.5 text-[13px] font-semibold text-stone-900">
                      {selectedMessage.suggested_match.label}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <StatusPill tone={confidenceBadge(selectedMessage.suggested_match.confidence).tone}>
                        {confidenceBadge(selectedMessage.suggested_match.confidence).label} confidence
                      </StatusPill>
                      <span className="font-mono text-[10px] uppercase tracking-wide text-stone-500">
                        {selectedMessage.suggested_match.basis.replaceAll("_", " ")}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[12px] text-stone-600">
                      {selectedMessage.suggested_match.importer_name}
                    </p>
                    <div className="mt-2 flex flex-col gap-1.5">
                      <Button
                        disabled={pending}
                        onClick={() => void attach(selectedMessage, selectedMessage.suggested_match!.shipment_id)}
                      >
                        {pending ? (
                          <>
                            <Loader2 aria-hidden="true" className="animate-spin" />
                            Filing…
                          </>
                        ) : (
                          "Attach to existing"
                        )}
                      </Button>
                      <Link
                        className="text-center text-[11px] font-semibold text-indigo-700 hover:underline"
                        to={`/shipments/${selectedMessage.suggested_match.shipment_id}/verify`}
                      >
                        Open {selectedMessage.suggested_match.reference}
                      </Link>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-[1.5] text-stone-600">
                      <ShieldAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                      No shipment carries the identifiers on these pages. Opening one files the
                      documents and flags it for review.
                    </p>
                    <Button
                      className="mt-2 w-full"
                      disabled={pending}
                      onClick={() => void createShipment(selectedMessage)}
                    >
                      {pending ? (
                        <>
                          <Loader2 aria-hidden="true" className="animate-spin" />
                          Creating…
                        </>
                      ) : (
                        `Create shipment from these ${selectedMessage.attachments.length} documents`
                      )}
                    </Button>
                  </>
                )}

                <dl className="mt-3 space-y-1 border-t border-stone-100 pt-2 text-[11px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-stone-500">Arrived by</dt>
                    <dd className="font-mono text-stone-800">{selectedMessage.source}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-stone-500">Documents</dt>
                    <dd className="font-mono tabular-nums text-stone-800">
                      {selectedMessage.attachment_count}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-stone-500">Status</dt>
                    <dd className="font-mono text-stone-800">{selectedMessage.status}</dd>
                  </div>
                </dl>
              </Card>
            ) : null}
          </section>

          <section aria-label="Document preview" className="flex min-h-0 flex-col">
            <Card className="flex min-h-[420px] flex-1 flex-col overflow-hidden">
              {selectedAttachment ? (
                <>
                  <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-2.5 py-1.5">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Mono className="truncate text-[11px] font-semibold text-stone-800">
                        {selectedAttachment.filename}
                      </Mono>
                      <StatusPill tone={confidenceBadge(selectedAttachment.classification_confidence).tone}>
                        {selectedAttachment.document_type_label}
                      </StatusPill>
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5">
                      <CopyButton label="document hash" value={selectedAttachment.file_hash} />
                      <a
                        className="text-[11px] font-semibold text-indigo-700 hover:underline"
                        href={selectedAttachment.preview_url}
                        rel="noreferrer"
                        target="_blank"
                      >
                        Open Raw File
                      </a>
                    </span>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto bg-stone-100/60 p-2">
                    <RouteBoundary
                      childrenUrl={selectedAttachment.preview_url}
                      screen="PDF viewer"
                      variant="pane"
                    >
                      <Suspense fallback={<LoadingState label="Rendering source PDF…" />}>
                        <SourcePdf
                          onDocumentLoaded={() => undefined}
                          onError={() => undefined}
                          page={1}
                          rotate={0}
                          scale={1}
                          url={selectedAttachment.preview_url}
                        />
                      </Suspense>
                    </RouteBoundary>
                  </div>
                </>
              ) : (
                <div className="grid flex-1 place-items-center p-8 text-center">
                  <p className="text-[12px] text-stone-500">
                    Pick a document on the left to read it here.
                  </p>
                </div>
              )}
            </Card>
          </section>
        </div>
      )}
    </div>
  );
}
