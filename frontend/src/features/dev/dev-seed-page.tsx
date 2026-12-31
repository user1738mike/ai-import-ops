import { Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { StatusPill } from "../../components/data/status-pill";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import {
  deleteAcdTestShipments,
  seedAcdTestShipment,
  type DevAcdSeedResult,
} from "../../lib/api";

/** Local-only ACD fixture controls; the route itself is compiled out of production builds. */
export function DevSeedPage() {
  const { pushToast } = useToast();
  const [busy, setBusy] = useState<"good" | "mismatch" | "delete" | null>(null);
  const [result, setResult] = useState<DevAcdSeedResult | null>(null);

  async function seed(mode: "good" | "mismatch") {
    setBusy(mode);
    try {
      const seeded = await seedAcdTestShipment(mode);
      setResult(seeded);
      pushToast({
        description: (
          <>
            Created <span className="font-mono tabular-nums">{seeded.reference}</span>.{" "}
            <Link
              className="font-semibold text-indigo-700 underline-offset-2 hover:underline"
              to={`/shipments/${seeded.id}/verify`}
            >
              Open Verify
            </Link>
          </>
        ),
        title: "ACD test shipment seeded",
      });
    } catch (error) {
      pushToast({
        description:
          error instanceof Error ? error.message : "Could not seed the ACD test shipment.",
        title: "Seeding failed",
        tone: "error",
      });
    } finally {
      setBusy(null);
    }
  }

  async function removeTestShipments() {
    setBusy("delete");
    try {
      const deleted = await deleteAcdTestShipments();
      setResult(null);
      pushToast({
        description: deleted.deleted.length
          ? `Deleted ${deleted.deleted.join(", ")}.`
          : "No ACD test shipments were present.",
        title: "Test shipments deleted",
      });
    } catch (error) {
      pushToast({
        description:
          error instanceof Error ? error.message : "Could not delete the ACD test shipments.",
        title: "Deletion failed",
        tone: "error",
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl p-5">
      <div className="rounded-lg border border-stone-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-[15px] font-semibold text-stone-900">ACD test fixtures</h1>
          <StatusPill tone="amber">Development only</StatusPill>
        </div>
        <p className="mt-1.5 max-w-xl text-[13px] leading-[1.5] text-stone-600">
          Seed the checked-in good or intentionally mismatched ACD packet, review it in the
          document workbench, then remove both test shipments when you are finished.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={busy !== null} onClick={() => void seed("good")}>
            {busy === "good" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            Seed Good ACD Shipment
          </Button>
          <Button
            disabled={busy !== null}
            onClick={() => void seed("mismatch")}
            variant="outline"
          >
            {busy === "mismatch" ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : null}
            Seed Mismatch ACD Shipment
          </Button>
          <Button
            disabled={busy !== null}
            onClick={() => void removeTestShipments()}
            variant="destructive"
          >
            {busy === "delete" ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <Trash2 aria-hidden="true" />
            )}
            Delete Test Shipments
          </Button>
        </div>

        {result ? (
          <div className="mt-5 rounded-md border border-stone-200 bg-stone-50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[13px] font-semibold tabular-nums text-stone-900">
                {result.reference}
              </span>
              <StatusPill tone={result.passed ? "emerald" : "red"}>
                {result.passed ? "Check passed" : "Check failed"}
              </StatusPill>
              <Link
                className="ml-auto text-[12px] font-semibold text-indigo-700 underline-offset-2 hover:underline"
                to={`/shipments/${result.id}/verify`}
              >
                Open Verify
              </Link>
            </div>
            <p className="mt-1.5 text-[12px] text-stone-600">
              {result.discrepancies.length} discrepanc{result.discrepancies.length === 1 ? "y" : "ies"}
              {result.missing_documents.length
                ? ` · missing ${result.missing_documents.join(", ")}`
                : ""}
            </p>
          </div>
        ) : null}
      </div>
    </main>
  );
}
