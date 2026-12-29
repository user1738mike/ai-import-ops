import { Link2, Link2Off, Loader2 } from "lucide-react";
import { useState } from "react";

import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { useToast } from "../../components/ui/toast";
import { createClientLink, revokeClientLink } from "../../lib/api";
import type { ClientPortalLink } from "../../lib/types";

/**
 * Share, copy, revoke.
 *
 * The three controls are the whole lifecycle of one capability, so only the ones
 * that can act are shown: no link means "Share", a live link means "Copy" and
 * "Revoke". Copy is the only place the URL is exposed, and it says so when the
 * clipboard refuses instead of pretending it worked.
 */
export function ClientLinkControls({
  shipmentId,
  link,
  onChanged,
}: {
  shipmentId: number;
  link: ClientPortalLink | null;
  onChanged: () => void;
}) {
  const { pushToast } = useToast();
  const [busy, setBusy] = useState<"share" | "revoke" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);

  function portalUrl(target: ClientPortalLink): string {
    return `${window.location.origin}${target.portal_path}`;
  }

  async function share() {
    setBusy("share");
    setError(null);
    try {
      const created = await createClientLink(shipmentId);
      pushToast({
        title: created.rotated ? "New client link created" : "Client link ready",
        description: created.rotated
          ? "The previous link stopped working. Copy the new one."
          : "Copy it and send it to your importer.",
      });
      onChanged();
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not share.";
      setError(message);
      pushToast({ title: "Could not create a link", description: message, tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function copy(target: ClientPortalLink) {
    setError(null);
    try {
      await navigator.clipboard.writeText(portalUrl(target));
      pushToast({
        title: "Link copied",
        description: "Send it to your importer — it opens this shipment only.",
      });
    } catch {
      // The clipboard needs a secure context and a user gesture; when it is
      // refused the link is still real, so say what happened and show it.
      setError(`Copy failed. The link is ${portalUrl(target)}`);
    }
  }

  async function revoke() {
    setBusy("revoke");
    setError(null);
    try {
      await revokeClientLink(shipmentId);
      setRevokeOpen(false);
      pushToast({
        title: "Client link revoked",
        description: "The URL stopped working immediately. The share is kept in the history.",
      });
      onChanged();
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not revoke.";
      setError(message);
      pushToast({ title: "Could not revoke the link", description: message, tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {link ? (
        <>
          <Button
            aria-label="Copy client link"
            onClick={() => void copy(link)}
            size="small"
            variant="outline"
            title={
              link.last_viewed_at
                ? `Last opened ${new Date(link.last_viewed_at).toLocaleString()}`
                : "The importer has not opened this link yet"
            }
          >
            <Link2 aria-hidden="true" />
            Copy link
          </Button>
          <Button
            aria-label="Revoke client link"
            disabled={busy === "revoke"}
            onClick={() => setRevokeOpen(true)}
            size="small"
            variant="ghost"
            className="text-red-700 hover:bg-red-50 hover:text-red-800"
          >
            <Link2Off aria-hidden="true" />
            Revoke
          </Button>
        </>
      ) : (
        <Button
          aria-label="Share client link"
          disabled={busy === "share"}
          onClick={() => void share()}
          size="small"
          variant="outline"
        >
          {busy === "share" ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : (
            <Link2 aria-hidden="true" />
          )}
          Share client link
        </Button>
      )}

      {error ? (
        <Alert className="max-w-72 py-1 text-[11px]" tone="error">
          {error}
        </Alert>
      ) : null}

      <Dialog onOpenChange={setRevokeOpen} open={revokeOpen}>
        <DialogContent
          description="Anyone holding the current URL loses access at once. You can share a fresh link afterwards."
          title="Revoke this client link?"
        >
          <div className="space-y-3 px-4 py-4">
            <p className="text-[13px] leading-relaxed text-stone-600">
              Your importer&apos;s page stops loading, and questions already asked stay on file.
              This cannot be undone — a new share makes a new link.
            </p>
            <div className="flex justify-end gap-2 border-t border-stone-100 pt-3">
              <Button
                disabled={busy === "revoke"}
                onClick={() => setRevokeOpen(false)}
                size="small"
                variant="ghost"
              >
                Keep link
              </Button>
              <Button
                disabled={busy === "revoke"}
                onClick={() => void revoke()}
                size="small"
                variant="destructive"
              >
                {busy === "revoke" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                Revoke link
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
