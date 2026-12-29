import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Inbox,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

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
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { useRegisterPageMeta } from "../../components/layout/page-meta";
import {
  attachInboxMessage,
  createShipmentFromInbox,
  dismissInboxMessage,
  getInbox,
  getInboxActivity,
  getInboxShipmentGroups,
  getShipmentPage,
  reclassifyInboxAttachment,
  retryInboxMessage,
} from "../../lib/api";
import { useInbox, type InboxStatusFilter } from "../../lib/inbox-store";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs";
import type {
  DocumentType,
  InboxActivityEvent,
  InboxAttachment,
  InboxCounts,
  InboxMessage,
  InboxShipmentGroup,
  InboxSuggestedMatch,
} from "../../lib/types";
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

const FILTERS: { value: InboxStatusFilter; label: string }[] = [
  { value: "waiting", label: "Waiting" },
  { value: "unprocessed", label: "Unprocessed" },
  { value: "needs_review", label: "Needs review" },
  { value: "matched", label: "Matched" },
  { value: "dismissed", label: "Dismissed" },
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

interface ShipmentOption {
  id: number;
  reference: string;
  importer_name: string;
  bill_or_awb_number: string;
}

/** One operational-summary card: a server count with the decision it drives. */
export function OverviewStrip({
  counts,
  loading,
  onWaiting,
  onNeedsReview,
  onFailed,
}: {
  counts: InboxCounts;
  loading: boolean;
  onWaiting: () => void;
  onNeedsReview: () => void;
  onFailed: () => void;
}) {
  const value = (count: number | undefined) => (loading ? "…" : (count ?? 0));
  const cards: { label: string; value: number | undefined; hint: string; action?: () => void }[] = [
    {
      label: "Waiting messages",
      value: counts.waiting,
      hint: "Unprocessed and classified packets",
      action: onWaiting,
    },
    {
      label: "Needs review",
      value: counts.needs_review,
      hint: "Unclassified or under 80% confidence",
      action: onNeedsReview,
    },
    {
      label: "Processing failed",
      value: counts.processing_failed,
      hint: "Readable again from Needs attention",
      action: onFailed,
    },
    {
      label: "Documents waiting",
      value: counts.attachments,
      hint: "Attachments inside waiting packets",
      action: onWaiting,
    },
  ];
  return (
    <section aria-label="Inbox overview" className="grid grid-cols-2 gap-2 px-4 pb-2 xl:grid-cols-4">
      {cards.map((card) => (
        <button
          aria-label={`${card.label}: ${value(card.value)}. ${card.hint}`}
          className="rounded-xl border border-stone-200 bg-white p-3 text-left outline-none transition-colors hover:border-indigo-300 focus-visible:ring-2 focus-visible:ring-indigo-500"
          key={card.label}
          onClick={card.action}
          type="button"
        >
          <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            {card.label}
          </span>
          <span className="mt-1 block text-[20px] font-semibold leading-none tabular-nums text-stone-900">
            {value(card.value)}
          </span>
          <span className="mt-1 block text-[11px] text-stone-500">{card.hint}</span>
        </button>
      ))}
    </section>
  );
}

export interface AttentionItem {
  message: InboxMessage;
  reasons: string[];
  tone: PillTone;
}

/**
 * Why each waiting packet needs a clerk, grouped from the queue the API
 * returned. The categories mirror the server's own signals — processing
 * state, classification confidence and candidate spread — rather than
 * inventing a second opinion about the documents.
 */
export function attentionItemsForMessages(messages: InboxMessage[]): AttentionItem[] {
  const hashCounts = new Map<string, number>();
  for (const message of messages) {
    for (const attachment of message.attachments) {
      if (attachment.file_hash) {
        hashCounts.set(attachment.file_hash, (hashCounts.get(attachment.file_hash) ?? 0) + 1);
      }
    }
  }
  const items: AttentionItem[] = [];
  for (const message of messages) {
    const reasons: string[] = [];
    let tone: PillTone = "amber";
    const failed =
      message.processing_status === "failed" ||
      Boolean(message.processing_error) ||
      message.attachments.some((attachment) => attachment.processing_status === "failed");
    if (failed) {
      reasons.push("Processing failed");
      tone = "red";
    }
    const weak = message.attachments.some(
      (attachment) =>
        !attachment.document_type ||
        attachment.classification_confidence === null ||
        attachment.classification_confidence < 0.8,
    );
    if (weak) reasons.push("Unclassified or low-confidence document");
    const candidates: InboxSuggestedMatch[] =
      message.candidate_matches ??
      (message.suggested_match ? [message.suggested_match] : []);
    if (
      candidates.length >= 2 &&
      candidates[0]!.confidence - candidates[1]!.confidence <= 0.1
    ) {
      reasons.push("Ambiguous shipment match");
      if (tone !== "red") tone = "indigo";
    }
    if (!message.extracted_metadata?.importer_name || !message.extracted_metadata?.bill_or_awb_number) {
      reasons.push("Missing shipment identifiers");
    }
    if (
      message.attachments.some(
        (attachment) =>
          attachment.file_hash && (hashCounts.get(attachment.file_hash) ?? 0) > 1,
      )
    ) {
      reasons.push("Duplicate document");
    }
    if (reasons.length) items.push({ message, reasons, tone });
  }
  return items;
}

function ShipmentGroupsPanel({
  onOpenMessage,
}: {
  onOpenMessage: (messageId: number) => void;
}) {
  const [groups, setGroups] = useState<InboxShipmentGroup[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    getInboxShipmentGroups(controller.signal)
      .then((response) => {
        setGroups(response);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load the shipment groups.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => load(), [load]);

  if (loading && groups === null) {
    return (
      <Card className="mx-4 mt-2">
        <LoadingState label="Grouping packets by shipment…" />
      </Card>
    );
  }
  if (error && groups === null) {
    return (
      <div className="mx-4 mt-2">
        <ErrorState message={error} onRetry={load} title="Shipment groups unavailable" />
      </div>
    );
  }
  if (!groups?.length) {
    return (
      <EmptyState
        description="Nothing is waiting. When packets arrive, they will be grouped here by the shipment they appear to belong to, with the packet gaps shown before you open a file."
        title="No shipment groups yet"
      />
    );
  }
  return (
    <ul className="grid max-h-full gap-2 overflow-y-auto px-4 pb-3 pt-2 xl:grid-cols-2">
      {groups.map((group) => {
        const badge =
          group.grouping_confidence !== null
            ? confidenceBadge(group.grouping_confidence)
            : null;
        return (
          <li key={group.key}>
            <Card className="p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-semibold text-stone-900">
                    {group.reference}
                  </p>
                  <p className="truncate text-[12px] text-stone-600">
                    {group.importer_name || "Importer not read yet"}
                  </p>
                </div>
                {badge ? (
                  <StatusPill tone={badge.tone}>
                    {badge.label} grouping confidence
                  </StatusPill>
                ) : (
                  <StatusPill tone="neutral">No shipment claimed yet</StatusPill>
                )}
              </div>

              <div className="mt-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500">
                  <span>
                    Packet completeness · {group.document_slots_present}/
                    {group.document_slot_count} slots
                  </span>
                  <span className="font-mono tabular-nums">{group.completeness_percent}%</span>
                </div>
                <div
                  aria-hidden="true"
                  className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-100"
                >
                  <div
                    className="h-full rounded-full bg-indigo-500"
                    style={{ width: `${group.completeness_percent}%` }}
                  />
                </div>
                <p className="mt-1 text-[11px] text-stone-500">
                  {group.missing_document_labels.length
                    ? `Still missing: ${group.missing_document_labels.join(", ")}`
                    : "Every packet slot is present."}
                </p>
              </div>

              <ul className="mt-2 space-y-1">
                {group.messages.map((message) => (
                  <li key={message.id}>
                    <button
                      aria-label={`Review ${message.subject || "packet"}`}
                      className="flex w-full items-center justify-between gap-2 rounded border border-stone-200 px-2 py-1.5 text-left outline-none transition-colors hover:border-indigo-300 focus-visible:ring-2 focus-visible:ring-indigo-500"
                      onClick={() => onOpenMessage(message.id)}
                      type="button"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[12px] font-medium text-stone-800">
                          {message.subject || "(no subject)"}
                        </span>
                        <span className="block truncate text-[11px] text-stone-500">
                          {formatTimestamp(message.received_at)} · {message.attachment_count}{" "}
                          document(s)
                        </span>
                      </span>
                      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-stone-400" />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] tabular-nums text-stone-500">
                {group.message_count} packet{group.message_count === 1 ? "" : "s"} ·{" "}
                {group.document_count} document{group.document_count === 1 ? "" : "s"} · latest{" "}
                {formatTimestamp(group.latest_received_at)}
              </p>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

function NeedsAttentionPanel({
  onOpenMessage,
  onRetry,
}: {
  onOpenMessage: (messageId: number, attachmentId?: number | null) => void;
  onRetry: (message: InboxMessage) => Promise<void>;
}) {
  const [messages, setMessages] = useState<InboxMessage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    getInbox({ status: "waiting", page: 1, page_size: 100 }, controller.signal)
      .then((response) => {
        setMessages(response.results);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load the waiting queue.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => load(), [load]);

  if (loading && messages === null) {
    return (
      <Card className="mx-4 mt-2">
        <LoadingState label="Reading the waiting queue…" />
      </Card>
    );
  }
  if (error && messages === null) {
    return (
      <div className="mx-4 mt-2">
        <ErrorState message={error} onRetry={load} title="Needs attention unavailable" />
      </div>
    );
  }

  const items = attentionItemsForMessages(messages ?? []);
  if (!items.length) {
    return (
      <EmptyState
        description="Every waiting packet is classified confidently, carries its identifiers, and read without a processing failure."
        title="Nothing needs attention"
      />
    );
  }

  const reasonCounts = new Map<string, number>();
  for (const item of items) {
    for (const reason of item.reasons) {
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
  }

  return (
    <div className="min-h-0 px-4 pb-3 pt-2">
      <div className="flex flex-wrap items-center gap-1.5 pb-2" aria-label="Attention summary">
        {[...reasonCounts.entries()].map(([reason, count]) => (
          <StatusPill key={reason} tone={reason === "Processing failed" ? "red" : "amber"}>
            {reason}: {count}
          </StatusPill>
        ))}
      </div>
      <ul className="space-y-2 overflow-y-auto">
        {items.map((item) => {
          const failed = item.reasons.includes("Processing failed");
          const weakAttachment =
            item.message.attachments.find(
              (attachment) =>
                !attachment.document_type ||
                attachment.classification_confidence === null ||
                attachment.classification_confidence < 0.8,
            ) ?? item.message.attachments[0];
          return (
            <li key={item.message.id}>
              <Card className="p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-stone-900">
                      {item.message.subject || "(no subject)"}
                    </p>
                    <p className="truncate text-[11px] text-stone-500">
                      {item.message.from_email || "unknown sender"} ·{" "}
                      {formatTimestamp(item.message.received_at)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {item.reasons.map((reason) => (
                      <StatusPill
                        key={reason}
                        tone={reason === "Processing failed" ? "red" : item.tone}
                      >
                        {reason}
                      </StatusPill>
                    ))}
                  </div>
                </div>
                {failed && item.message.processing_error ? (
                  <p className="mt-1.5 truncate text-[12px] text-red-700">
                    {item.message.processing_error}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button
                    onClick={() =>
                      onOpenMessage(item.message.id, weakAttachment?.id ?? null)
                    }
                    size="small"
                  >
                    Review in Incoming
                  </Button>
                  {failed ? (
                    <Button
                      onClick={() => void onRetry(item.message).then(() => load())}
                      size="small"
                      variant="outline"
                    >
                      <RefreshCw aria-hidden="true" />
                      Retry processing
                    </Button>
                  ) : null}
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const ACTIVITY_ICONS: Record<string, typeof Mail> = {
  received: Mail,
  classified: FileText,
  matched: Check,
  shipment_created: Inbox,
  manual_correction: ShieldAlert,
  processing_failed: X,
};

function ActivityPanel({
  onOpenMessage,
}: {
  onOpenMessage: (messageId: number) => void;
}) {
  const [events, setEvents] = useState<InboxActivityEvent[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    getInboxActivity(30, controller.signal)
      .then((response) => {
        setEvents(response);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load the inbox activity.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => load(), [load]);

  if (loading && events === null) {
    return (
      <Card className="mx-4 mt-2">
        <LoadingState label="Reading inbox activity…" />
      </Card>
    );
  }
  if (error && events === null) {
    return (
      <div className="mx-4 mt-2">
        <ErrorState message={error} onRetry={load} title="Activity unavailable" />
      </div>
    );
  }
  if (!events?.length) {
    return (
      <EmptyState
        description="Receipts, classifications, matches and corrections will appear here as the mailbox is processed."
        title="No activity yet"
      />
    );
  }
  return (
    <ul className="min-h-0 space-y-2 overflow-y-auto px-4 pb-3 pt-2">
      {events.map((event, index) => {
        const Icon = ACTIVITY_ICONS[event.kind] ?? FileText;
        const tone: PillTone =
          event.kind === "processing_failed"
            ? "red"
            : event.kind === "manual_correction"
              ? "amber"
              : event.kind === "received" || event.kind === "classified"
                ? "neutral"
                : "emerald";
        return (
          <li key={`${event.kind}-${event.occurred_at}-${index}`}>
            <Card className="flex items-start gap-2.5 p-3">
              <span className="mt-0.5 text-stone-400">
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusPill tone={tone}>{event.title}</StatusPill>
                  <span className="text-[11px] tabular-nums text-stone-500">
                    {formatTimestamp(event.occurred_at)}
                  </span>
                </div>
                <p className="mt-1 truncate text-[12px] text-stone-700">{event.detail}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {event.message_id ? (
                    <Button
                      aria-label={`Open packet from ${event.title.toLowerCase()} activity`}
                      onClick={() => onOpenMessage(event.message_id!)}
                      size="xs"
                      variant="outline"
                    >
                      Open packet
                    </Button>
                  ) : null}
                  {event.shipment_id ? (
                    <Link
                      className="inline-flex h-6 items-center rounded-md px-2 text-[11px] font-semibold text-indigo-700 hover:underline"
                      to={`/shipments/${event.shipment_id}/verify`}
                    >
                      Open {event.shipment_reference || "shipment"}
                    </Link>
                  ) : null}
                </div>
              </div>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The inbox: mail on the left, what it looks like it belongs to in the middle,
 * and the document itself on the right. Search, filters and paging are the
 * server's job — this screen holds one page at a time. Nothing here writes a
 * shipment without a clerk pressing something, and nothing renders a control
 * the API cannot serve.
 */
export function InboxPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { messages, counts, pagination, query, setQuery, loading, error, refresh } = useInbox();
  const [selectedMessageId, setSelectedMessageId] = useState<number | null>(() => {
    const value = Number(searchParams.get("message"));
    return Number.isInteger(value) && value > 0 ? value : null;
  });
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<number | null>(() => {
    const value = Number(searchParams.get("attachment"));
    return Number.isInteger(value) && value > 0 ? value : null;
  });
  const [includedIds, setIncludedIds] = useState<number[]>([]);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [searchText, setSearchText] = useState(query.q);
  const sentSearch = useRef(query.q);
  const [rejectedShipmentId, setRejectedShipmentId] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shipmentSearch, setShipmentSearch] = useState("");
  const [shipmentOptions, setShipmentOptions] = useState<ShipmentOption[]>([]);
  const [metadataForm, setMetadataForm] = useState({
    reference: "",
    importer_name: "",
    bill_or_awb_number: "",
    port_of_loading: "",
    port_of_discharge: "",
    ata_date: "",
  });
  const [previewPage, setPreviewPage] = useState(1);
  const [previewScale, setPreviewScale] = useState(1);
  const [previewPages, setPreviewPages] = useState<number | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [viewerKey, setViewerKey] = useState(0);
  const [selectedEvidence, setSelectedEvidence] = useState<string | null>(null);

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

  function selectMessage(message: InboxMessage, attachmentId?: number | null) {
    setSelectedMessageId(message.id);
    setSelectedAttachmentId(attachmentId ?? message.attachments[0]?.id ?? null);
    const next = new URLSearchParams(searchParams);
    next.set("message", String(message.id));
    const attachment = attachmentId ?? message.attachments[0]?.id;
    if (attachment) next.set("attachment", String(attachment));
    else next.delete("attachment");
    setSearchParams(next, { replace: true });
  }

  // The command-centre sections share one URL: ?view=groups|attention|activity
  // (absent means the Incoming triage workspace). Selection params survive
  // section switches so a clerk can jump from a group or an activity row
  // straight into the packet.
  const viewParam = searchParams.get("view");
  const view =
    viewParam === "groups" || viewParam === "attention" || viewParam === "activity"
      ? viewParam
      : "incoming";

  function changeView(nextView: string) {
    const next = new URLSearchParams(searchParams);
    if (nextView === "incoming") next.delete("view");
    else next.set("view", nextView);
    setSearchParams(next, { replace: true });
  }

  function openMessageById(
    messageId: number,
    status: InboxStatusFilter = "waiting",
    attachmentId?: number | null,
  ) {
    setQuery({ status });
    setSelectedMessageId(messageId);
    setSelectedAttachmentId(attachmentId ?? null);
    const next = new URLSearchParams(searchParams);
    next.set("message", String(messageId));
    if (attachmentId) next.set("attachment", String(attachmentId));
    else next.delete("attachment");
    next.delete("view");
    setSearchParams(next, { replace: true });
  }

  // A new packet starts with every attachment included and the inferred
  // metadata the pages stated; edits survive refreshes of the same packet.
  useEffect(() => {
    setActionError(null);
    setActionNotice(null);
    setRejectedShipmentId(null);
    setPickerOpen(false);
    setIncludedIds(selectedMessage?.attachments.map((attachment) => attachment.id) ?? []);
    const metadata = selectedMessage?.extracted_metadata;
    setMetadataForm({
      reference: "",
      importer_name: metadata?.importer_name ?? "",
      bill_or_awb_number: metadata?.bill_or_awb_number ?? "",
      port_of_loading: metadata?.port_of_loading ?? "",
      port_of_discharge: metadata?.port_of_discharge ?? "",
      ata_date: metadata?.ata_date ?? "",
    });
    // Keyed by message id on purpose: refreshing the same packet must not
    // clobber corrections already typed into the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMessage?.id]);

  useEffect(() => {
    setPreviewPage(1);
    setPreviewScale(1);
    setPreviewPages(null);
    setPreviewError(null);
    setSelectedEvidence(null);
  }, [selectedAttachment?.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const value = searchText.trim();
      if (value !== sentSearch.current) {
        sentSearch.current = value;
        setQuery({ q: value });
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchText, setQuery]);

  useEffect(() => {
    if (!pickerOpen) return;
    const timer = window.setTimeout(() => {
      getShipmentPage({ search: shipmentSearch, page: 1, page_size: 10 })
        .then((response) =>
          setShipmentOptions(
            response.results.map((shipment) => ({
              id: shipment.id,
              reference: shipment.reference,
              importer_name: shipment.importer_name,
              bill_or_awb_number: shipment.bill_or_awb_number,
            })),
          ),
        )
        .catch(() => setShipmentOptions([]));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [pickerOpen, shipmentSearch]);

  async function run(action: () => Promise<void>, notice?: string) {
    setPending(true);
    setActionError(null);
    setActionNotice(null);
    try {
      await action();
      if (notice) setActionNotice(notice);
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
      const response = await createShipmentFromInbox(message.id, {
        attachment_ids: includedIds,
        reference: metadataForm.reference.trim() || undefined,
        importer_name: metadataForm.importer_name.trim(),
        bill_or_awb_number: metadataForm.bill_or_awb_number.trim(),
        port_of_loading: metadataForm.port_of_loading.trim().toUpperCase(),
        port_of_discharge: metadataForm.port_of_discharge.trim().toUpperCase(),
        ata_date: metadataForm.ata_date || undefined,
      });
      refresh();
      navigate(`/shipments/${response.shipment.id}/verify`);
    });
  }

  async function attach(message: InboxMessage, shipmentId: number) {
    await run(async () => {
      await attachInboxMessage(message.id, {
        shipment_id: shipmentId,
        attachment_ids: includedIds,
      });
      refresh();
      navigate(`/shipments/${shipmentId}/verify`);
    });
  }

  async function dismiss(message: InboxMessage) {
    await run(async () => {
      await dismissInboxMessage(message.id);
      setSelectedMessageId(null);
      setSelectedAttachmentId(null);
      const next = new URLSearchParams(searchParams);
      next.delete("message");
      next.delete("attachment");
      setSearchParams(next, { replace: true });
      refresh();
    });
  }

  async function reclassify(attachment: InboxAttachment, documentType: DocumentType) {
    await run(
      async () => {
        await reclassifyInboxAttachment(attachment.id, documentType);
        refresh();
      },
      `${attachment.filename} reclassified as ${documentTypeLabel(documentType)}.`,
    );
  }

  async function retry(message: InboxMessage) {
    await run(
      async () => {
        await retryInboxMessage(message.id);
        refresh();
      },
      "Processing restarted for this message.",
    );
  }

  function toggleIncluded(attachmentId: number, included: boolean) {
    setIncludedIds((current) =>
      included
        ? [...new Set([...current, attachmentId])]
        : current.filter((id) => id !== attachmentId),
    );
  }

  const waitingDocuments = counts.attachments;
  const candidates = useMemo<InboxSuggestedMatch[]>(() => {
    if (!selectedMessage) return [];
    const list =
      selectedMessage.candidate_matches ??
      (selectedMessage.suggested_match ? [selectedMessage.suggested_match] : []);
    return list.filter((candidate) => candidate.shipment_id !== rejectedShipmentId);
  }, [selectedMessage, rejectedShipmentId]);
  const suggested = candidates[0] ?? null;
  const metadata = selectedMessage?.extracted_metadata;

  function metadataRows(): { label: string; value: string; sourceId: number | null }[] {
    if (!metadata) return [];
    const rows: { label: string; value: string; sourceId: number | null }[] = [];
    const add = (label: string, value: string, sourceKey: string) => {
      if (value) rows.push({ label, value, sourceId: metadata.sources[sourceKey] ?? null });
    };
    add("Importer", metadata.importer_name, "importer_name");
    add("Supplier", metadata.supplier_name, "supplier_name");
    add("B/L number", metadata.bill_or_awb_number, "bill_or_awb_number");
    for (const container of metadata.container_numbers) {
      add("Container", container, `container:${container}`);
    }
    for (const invoice of metadata.invoice_numbers) {
      add("Invoice", invoice, `invoice:${invoice}`);
    }
    add("POL", metadata.port_of_loading, "port_of_loading");
    add("POD", metadata.port_of_discharge, "port_of_discharge");
    add("ETA", metadata.eta_date, "eta_date");
    add("ATA", metadata.ata_date, "ata_date");
    return rows;
  }

  const filtersToShow = FILTERS.filter(
    (filter) => filter.value !== "dismissed" || counts.can_view_dismissed,
  );
  const isFiltered = query.q.trim() !== "" || query.status !== "waiting";

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="flex flex-wrap items-end justify-between gap-2 px-4 pb-2 pt-3">
        <div>
          <h1 className="flex items-center gap-1.5 text-[16px] font-semibold tracking-tight text-stone-900">
            <Inbox aria-hidden="true" className="size-4 text-indigo-600" />
            Intelligence Inbox
          </h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Incoming shipment documents, classified and grouped before you open them — review
            exceptions, approve the suggested shipment, and move on.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Mono className="text-[11px] tabular-nums text-stone-500">
            {loading && !messages.length ? "…" : counts.waiting} message
            {counts.waiting === 1 ? "" : "s"} · {waitingDocuments} document
            {waitingDocuments === 1 ? "" : "s"}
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
      {actionNotice ? (
        <div className="px-4 pb-2">
          <Alert title="Done" tone="success">
            {actionNotice}
          </Alert>
        </div>
      ) : null}

      {!(error && !messages.length) ? (
        <OverviewStrip
          counts={counts}
          loading={loading && !messages.length}
          onFailed={() => changeView("attention")}
          onNeedsReview={() => {
            changeView("incoming");
            setQuery({ status: "needs_review" });
          }}
          onWaiting={() => {
            changeView("incoming");
            setQuery({ status: "waiting" });
          }}
        />
      ) : null}

      <Tabs
        className="flex min-h-0 flex-1 flex-col"
        onValueChange={changeView}
        value={view}
      >
        <TabsList aria-label="Intelligence Inbox sections" className="mx-4">
          <TabsTrigger value="incoming">Incoming</TabsTrigger>
          <TabsTrigger value="groups">Shipment groups</TabsTrigger>
          <TabsTrigger value="attention">Needs attention</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent className="flex min-h-0 flex-1 flex-col" value="incoming">
      {loading && !messages.length ? (
        <Card className="m-3">
          <LoadingState label="Reading the inbox…" />
        </Card>
      ) : error && !messages.length ? (
        <div className="px-3">
          <ErrorState message={error} onRetry={refresh} title="Inbox unavailable" />
        </div>
      ) : !messages.length ? (
        isFiltered ? (
          <EmptyState
            description="Nothing matches this search and filter. Clear the search or choose a different filter."
            title="No messages match"
          />
        ) : (
          <EmptyState
            description="No unassigned documents need your attention."
            title="All caught up"
          />
        )
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 px-3 pb-3 xl:grid-cols-[minmax(300px,360px)_minmax(260px,320px)_minmax(320px,1fr)]">
          <section aria-label="Unassigned messages" className="flex min-h-0 flex-col gap-2">
            <div className="space-y-2">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-stone-400"
                />
                <Input
                  aria-label="Search inbox"
                  className="pl-8"
                  onChange={(event) => setSearchText(event.currentTarget.value)}
                  placeholder="Sender, subject, B/L, reference, importer…"
                  value={searchText}
                />
              </div>
              <div aria-label="Inbox filters" className="flex flex-wrap gap-1" role="group">
                {filtersToShow.map((filter) => (
                  <Button
                    aria-pressed={query.status === filter.value}
                    key={filter.value}
                    onClick={() => setQuery({ status: filter.value })}
                    size="xs"
                    variant={query.status === filter.value ? "primary" : "outline"}
                  >
                    {filter.label}
                  </Button>
                ))}
              </div>
            </div>

            <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto">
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
                          onClick={() => selectMessage(message)}
                          type="button"
                        >
                          <span className="block truncate text-[13px] font-semibold text-stone-900">
                            {message.subject || "(no subject)"}
                          </span>
                          <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-stone-500">
                            <Mail aria-hidden="true" className="size-3 shrink-0" />
                            <span className="truncate font-mono">
                              {message.from_email || "unknown sender"}
                            </span>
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

                      {message.processing_status === "failed" ? (
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate text-[11px] text-red-700">
                            Processing failed
                            {message.processing_error ? ` — ${message.processing_error}` : ""}
                          </span>
                          <Button
                            disabled={pending}
                            onClick={() => void retry(message)}
                            size="xs"
                            variant="outline"
                          >
                            Retry
                          </Button>
                        </div>
                      ) : message.processing_status === "pending" ? (
                        <p className="mt-2 text-[11px] text-stone-500">Processing queued…</p>
                      ) : null}

                      <ul className="mt-2 space-y-1">
                        {message.attachments.map((attachment) => {
                          const badge = confidenceBadge(attachment.classification_confidence);
                          const chosen = selectedAttachment?.id === attachment.id;
                          const canReclassify =
                            !attachment.reclassified_by &&
                            (attachment.classification_confidence === null ||
                              attachment.classification_confidence < 0.8);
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
                              <input
                                aria-label={`Include ${attachment.filename}`}
                                checked={includedIds.includes(attachment.id)}
                                className="size-3.5 shrink-0 accent-indigo-600"
                                onChange={(event) =>
                                  toggleIncluded(attachment.id, event.currentTarget.checked)
                                }
                                type="checkbox"
                              />
                              <button
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                                onClick={() => selectMessage(message, attachment.id)}
                                type="button"
                              >
                                <FileText
                                  aria-hidden="true"
                                  className="size-3.5 shrink-0 text-stone-400"
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[11px] font-medium text-stone-800">
                                    {attachment.filename}
                                  </span>
                                  <span className="block truncate font-mono text-[10px] tabular-nums text-stone-500">
                                    {attachment.document_type_label} ·{" "}
                                    {formatBytes(attachment.file_size)}
                                  </span>
                                </span>
                              </button>
                              <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                              {canReclassify ? (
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
                              ) : attachment.reclassified_by ? (
                                <StatusPill tone="indigo">Verified type</StatusPill>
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

            <div className="flex items-center justify-between gap-2">
              <Button
                disabled={!pagination.has_previous || loading}
                onClick={() =>
                  pagination.previous_page && setQuery({ page: pagination.previous_page })
                }
                size="small"
                variant="outline"
              >
                <ChevronLeft aria-hidden="true" />
                Previous
              </Button>
              <span className="text-[11px] tabular-nums text-stone-500">
                Page {pagination.page} of {pagination.total_pages}
              </span>
              <Button
                disabled={!pagination.has_next || loading}
                onClick={() => pagination.next_page && setQuery({ page: pagination.next_page })}
                size="small"
                variant="outline"
              >
                Next
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </section>

          <section aria-label="Suggested shipment" className="min-h-0 space-y-2 overflow-y-auto">
            {selectedMessage ? (
              <>
                <Card className="p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      Extracted from documents
                    </p>
                    <StatusPill tone="neutral">Not yet verified</StatusPill>
                  </div>
                  {metadataRows().length ? (
                    <dl className="mt-2 space-y-1 text-[12px]">
                      {metadataRows().map((row) => (
                        <div className="flex items-baseline justify-between gap-2" key={row.label + row.value}>
                          <dt className="shrink-0 text-stone-500">{row.label}</dt>
                          <dd className="min-w-0 text-right">
                            {row.sourceId && selectedMessage ? (
                              <button
                                className="font-mono font-medium text-indigo-700 hover:underline"
                                onClick={() => {
                                  selectMessage(selectedMessage, row.sourceId);
                                  setPreviewPage(1);
                                }}
                                type="button"
                              >
                                {row.value}
                              </button>
                            ) : (
                              <span className="font-mono font-medium text-stone-800">
                                {row.value}
                              </span>
                            )}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="mt-1.5 text-[12px] text-stone-600">
                      No shipment identifiers were read from these pages yet.
                    </p>
                  )}
                </Card>

                <Card className="p-3">
                  {suggested ? (
                    <>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                        Suggested shipment match
                      </p>
                      <p className="mt-1.5 text-[13px] font-semibold text-stone-900">
                        {suggested.reference}
                      </p>
                      <p className="text-[12px] text-stone-600">{suggested.importer_name}</p>
                      <p className="mt-1 text-[12px] text-stone-600">{suggested.reason}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <StatusPill
                          tone={confidenceBadge(suggested.confidence).tone}
                        >
                          {confidenceBadge(suggested.confidence).label} confidence
                        </StatusPill>
                        <span className="font-mono text-[10px] uppercase tracking-wide text-stone-500">
                          {suggested.basis.replaceAll("_", " ")}
                        </span>
                      </div>
                      {suggested.supporting_identifiers?.length ? (
                        <div className="mt-2">
                          <p className="text-[11px] font-medium text-stone-500">
                            Supporting identifiers
                          </p>
                          <ul className="mt-0.5 list-disc pl-4 text-[12px] text-stone-700">
                            {suggested.supporting_identifiers.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {suggested.conflicting_identifiers?.length ? (
                        <div className="mt-2">
                          <p className="text-[11px] font-medium text-red-700">
                            Conflicting identifiers
                          </p>
                          <ul className="mt-0.5 list-disc pl-4 text-[12px] text-red-700">
                            {suggested.conflicting_identifiers.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      <div className="mt-3 flex flex-col gap-1.5">
                        <Button
                          disabled={pending || includedIds.length === 0}
                          onClick={() => void attach(selectedMessage, suggested.shipment_id)}
                        >
                          {pending ? (
                            <>
                              <Loader2 aria-hidden="true" className="animate-spin" />
                              Filing…
                            </>
                          ) : (
                            "Attach to Existing Shipment"
                          )}
                        </Button>
                        <Button
                          disabled={pending}
                          onClick={() => setPickerOpen((value) => !value)}
                          variant="outline"
                        >
                          Choose Different Shipment
                        </Button>
                        <Button
                          disabled={pending}
                          onClick={() => {
                            setRejectedShipmentId(suggested.shipment_id);
                            setActionNotice(
                              `Suggestion ${suggested.reference} rejected. Choose another shipment or create a new one.`,
                            );
                          }}
                          size="small"
                          variant="ghost"
                        >
                          <X aria-hidden="true" />
                          Reject suggestion
                        </Button>
                        <Link
                          className="text-center text-[11px] font-semibold text-indigo-700 hover:underline"
                          to={`/shipments/${suggested.shipment_id}/verify`}
                        >
                          Open {suggested.reference}
                        </Link>
                      </div>

                      {pickerOpen ? (
                        <div className="mt-3 space-y-2 border-t border-stone-100 pt-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                            Choose a shipment
                          </p>
                          {candidates.length ? (
                            <ul className="space-y-1">
                              {candidates.map((candidate) => (
                                <li
                                  className="flex items-center justify-between gap-2 rounded border border-stone-200 px-2 py-1.5"
                                  key={candidate.shipment_id}
                                >
                                  <span className="min-w-0">
                                    <span className="block truncate text-[12px] font-medium text-stone-800">
                                      {candidate.reference}
                                    </span>
                                    <span className="block truncate text-[11px] text-stone-500">
                                      {candidate.importer_name} ·{" "}
                                      {confidenceBadge(candidate.confidence).label}
                                    </span>
                                  </span>
                                  <Button
                                    disabled={pending || includedIds.length === 0}
                                    onClick={() =>
                                      void attach(selectedMessage, candidate.shipment_id)
                                    }
                                    size="xs"
                                  >
                                    Attach
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="space-y-1">
                            <Label htmlFor="inbox-shipment-search">Search the register</Label>
                            <Input
                              id="inbox-shipment-search"
                              onChange={(event) => setShipmentSearch(event.currentTarget.value)}
                              placeholder="Reference, importer or B/L…"
                              value={shipmentSearch}
                            />
                          </div>
                          {shipmentOptions.length ? (
                            <ul className="space-y-1">
                              {shipmentOptions.map((option) => (
                                <li
                                  className="flex items-center justify-between gap-2 rounded border border-stone-200 px-2 py-1.5"
                                  key={option.id}
                                >
                                  <span className="min-w-0">
                                    <span className="block truncate text-[12px] font-medium text-stone-800">
                                      {option.reference}
                                    </span>
                                    <span className="block truncate text-[11px] text-stone-500">
                                      {option.importer_name}
                                      {option.bill_or_awb_number
                                        ? ` · ${option.bill_or_awb_number}`
                                        : ""}
                                    </span>
                                  </span>
                                  <Button
                                    disabled={pending || includedIds.length === 0}
                                    onClick={() => void attach(selectedMessage, option.id)}
                                    size="xs"
                                  >
                                    Attach
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-[11px] text-stone-500">
                              No register shipments match that search.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <p className="flex items-start gap-1.5 text-[12px] leading-[1.5] text-stone-700">
                        <ShieldAlert
                          aria-hidden="true"
                          className="mt-0.5 size-3.5 shrink-0 text-amber-600"
                        />
                        No existing shipment found. Check the inferred metadata, then create
                        the draft.
                      </p>
                      <div className="mt-3 grid grid-cols-1 gap-2">
                        <div className="space-y-1">
                          <Label htmlFor="inbox-importer">Importer</Label>
                          <Input
                            id="inbox-importer"
                            onChange={(event) =>
                              setMetadataForm({ ...metadataForm, importer_name: event.currentTarget.value })
                            }
                            value={metadataForm.importer_name}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="inbox-reference">Shipment reference (optional)</Label>
                          <Input
                            id="inbox-reference"
                            onChange={(event) =>
                              setMetadataForm({ ...metadataForm, reference: event.currentTarget.value })
                            }
                            placeholder="Auto-generated if blank"
                            value={metadataForm.reference}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="inbox-bill">B/L or AWB number</Label>
                          <Input
                            id="inbox-bill"
                            onChange={(event) =>
                              setMetadataForm({
                                ...metadataForm,
                                bill_or_awb_number: event.currentTarget.value,
                              })
                            }
                            value={metadataForm.bill_or_awb_number}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <Label htmlFor="inbox-pol">Port of loading</Label>
                            <Input
                              id="inbox-pol"
                              maxLength={5}
                              onChange={(event) =>
                                setMetadataForm({
                                  ...metadataForm,
                                  port_of_loading: event.currentTarget.value,
                                })
                              }
                              value={metadataForm.port_of_loading}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="inbox-pod">Port of discharge</Label>
                            <Input
                              id="inbox-pod"
                              maxLength={5}
                              onChange={(event) =>
                                setMetadataForm({
                                  ...metadataForm,
                                  port_of_discharge: event.currentTarget.value,
                                })
                              }
                              value={metadataForm.port_of_discharge}
                            />
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="inbox-ata">ATA date</Label>
                          <Input
                            id="inbox-ata"
                            onChange={(event) =>
                              setMetadataForm({ ...metadataForm, ata_date: event.currentTarget.value })
                            }
                            type="date"
                            value={metadataForm.ata_date}
                          />
                        </div>
                      </div>
                      <Button
                        className="mt-3 w-full"
                        disabled={pending || includedIds.length === 0}
                        onClick={() => void createShipment(selectedMessage)}
                      >
                        {pending ? (
                          <>
                            <Loader2 aria-hidden="true" className="animate-spin" />
                            Creating…
                          </>
                        ) : (
                          `Create Shipment from ${includedIds.length} Documents`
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
                    {selectedMessage.processing_status ? (
                      <div className="flex justify-between gap-2">
                        <dt className="text-stone-500">Processing</dt>
                        <dd className="font-mono text-stone-800">
                          {selectedMessage.processing_status}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </Card>
              </>
            ) : null}
          </section>

          <section aria-label="Document preview" className="flex min-h-0 flex-col">
            <Card className="flex min-h-[420px] flex-1 flex-col overflow-hidden">
              {selectedAttachment ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-2.5 py-1.5">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Mono className="truncate text-[11px] font-semibold text-stone-800">
                        {selectedAttachment.filename}
                      </Mono>
                      <StatusPill
                        tone={confidenceBadge(selectedAttachment.classification_confidence).tone}
                      >
                        {selectedAttachment.document_type_label}
                      </StatusPill>
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5">
                      <CopyButton label="document hash" value={selectedAttachment.file_hash} />
                      <a
                        aria-label={`Download ${selectedAttachment.filename}`}
                        className="inline-flex size-6 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100"
                        download={selectedAttachment.filename}
                        href={selectedAttachment.preview_url}
                      >
                        <Download aria-hidden="true" className="size-3.5" />
                      </a>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 border-b border-stone-200 px-2.5 py-1.5">
                    <Button
                      aria-label="Previous page"
                      disabled={previewPage <= 1}
                      onClick={() => setPreviewPage((page) => Math.max(1, page - 1))}
                      size="icon-sm"
                      variant="outline"
                    >
                      <ChevronLeft aria-hidden="true" />
                    </Button>
                    <span className="px-1 text-[11px] tabular-nums text-stone-600">
                      Page {previewPage} of {previewPages ?? "…"}
                    </span>
                    <Button
                      aria-label="Next page"
                      disabled={previewPages !== null && previewPage >= previewPages}
                      onClick={() =>
                        setPreviewPage((page) =>
                          previewPages ? Math.min(previewPages, page + 1) : page + 1,
                        )
                      }
                      size="icon-sm"
                      variant="outline"
                    >
                      <ChevronRight aria-hidden="true" />
                    </Button>
                    <span className="mx-1 h-4 w-px bg-stone-200" aria-hidden="true" />
                    <Button
                      aria-label="Zoom out"
                      disabled={previewScale <= 0.5}
                      onClick={() => setPreviewScale((scale) => Math.max(0.5, scale - 0.25))}
                      size="xs"
                      variant="outline"
                    >
                      −
                    </Button>
                    <button
                      aria-label="Reset zoom"
                      className="min-w-12 text-center text-[11px] tabular-nums text-stone-600 hover:underline"
                      onClick={() => setPreviewScale(1)}
                      type="button"
                    >
                      {Math.round(previewScale * 100)}%
                    </button>
                    <Button
                      aria-label="Zoom in"
                      disabled={previewScale >= 3}
                      onClick={() => setPreviewScale((scale) => Math.min(3, scale + 0.25))}
                      size="xs"
                      variant="outline"
                    >
                      +
                    </Button>
                  </div>

                  <div className="border-b border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[11px] text-stone-600">
                    {selectedAttachment.document_type_label} ·{" "}
                    {formatBytes(selectedAttachment.file_size)} ·{" "}
                    <span className="font-mono">{selectedAttachment.file_hash.slice(0, 12)}…</span>
                    {selectedAttachment.processing_status
                      ? ` · ${selectedAttachment.processing_status}`
                      : ""}
                  </div>

                  <div className="min-h-0 flex-1 overflow-auto bg-stone-100/60 p-2">
                    {previewError ? (
                      <div className="space-y-2 p-2">
                        <Alert title="Preview unavailable" tone="error">
                          {previewError}
                        </Alert>
                        <Button
                          onClick={() => {
                            setPreviewError(null);
                            setViewerKey((key) => key + 1);
                          }}
                          size="small"
                          variant="outline"
                        >
                          Retry preview
                        </Button>
                      </div>
                    ) : (
                      <RouteBoundary
                        childrenUrl={selectedAttachment.preview_url}
                        screen="PDF viewer"
                        variant="pane"
                      >
                        <Suspense fallback={<LoadingState label="Rendering source PDF…" />}>
                          <SourcePdf
                            key={`${selectedAttachment.id}-${viewerKey}`}
                            onDocumentLoaded={(numPages) => setPreviewPages(numPages)}
                            onError={(message) => setPreviewError(message)}
                            page={previewPage}
                            rotate={0}
                            scale={previewScale}
                            url={selectedAttachment.preview_url}
                          />
                        </Suspense>
                      </RouteBoundary>
                    )}
                  </div>

                  {selectedAttachment.extraction_evidence?.length ? (
                    <div className="max-h-44 overflow-y-auto border-t border-stone-200 px-2.5 py-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                        Extraction evidence
                      </p>
                      <ul className="mt-1 space-y-1">
                        {selectedAttachment.extraction_evidence.map((evidence) => (
                          <li key={evidence.field_name}>
                            <button
                              className={[
                                "flex w-full items-baseline justify-between gap-2 rounded px-1.5 py-1 text-left text-[11px]",
                                selectedEvidence === evidence.field_name
                                  ? "bg-indigo-50 text-indigo-900"
                                  : "text-stone-700 hover:bg-stone-50",
                              ].join(" ")}
                              onClick={() => {
                                setSelectedEvidence(evidence.field_name);
                                if (evidence.page_number) setPreviewPage(evidence.page_number);
                              }}
                              type="button"
                            >
                              <span className="min-w-0">
                                <span className="font-medium">
                                  {evidence.field_name.replaceAll("_", " ")}
                                </span>{" "}
                                <span className="font-mono">{String(evidence.value)}</span>
                                {evidence.source_snippet ? (
                                  <span className="block truncate text-stone-500">
                                    {evidence.source_snippet}
                                  </span>
                                ) : null}
                              </span>
                              <span className="shrink-0 tabular-nums text-stone-500">
                                {evidence.page_number ? `Page ${evidence.page_number}` : "No page"}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1 text-[10px] text-stone-400">
                        Page-level source shown; coordinate highlighting is only available
                        when the extraction recorded it.
                      </p>
                    </div>
                  ) : null}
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
        </TabsContent>

        <TabsContent className="flex min-h-0 flex-1 flex-col" value="groups">
          <ShipmentGroupsPanel onOpenMessage={(id) => openMessageById(id, "waiting")} />
        </TabsContent>

        <TabsContent className="flex min-h-0 flex-1 flex-col" value="attention">
          <NeedsAttentionPanel
            onOpenMessage={(id, attachmentId) =>
              openMessageById(id, "waiting", attachmentId)
            }
            onRetry={(message) => retry(message)}
          />
        </TabsContent>

        <TabsContent className="flex min-h-0 flex-1 flex-col" value="activity">
          <ActivityPanel onOpenMessage={(id) => openMessageById(id, "all")} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
