import { Loader2 } from "lucide-react";
import { useState } from "react";

import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { createImporterClient } from "../../lib/api";
import { useClientFilter, useWorkspace } from "../../lib/workspace-store";

interface NewClientDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Creates an importer client in the active workspace and scopes the register to it. */
export function NewClientDialog({ open, onOpenChange }: NewClientDialogProps) {
  const { refreshClients } = useWorkspace();
  const { setClientFilter } = useClientFilter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!name.trim()) {
      setError("A client name is required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await createImporterClient({
        name: name.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
      });
      refreshClients();
      setClientFilter(created);
      setName("");
      setEmail("");
      onOpenChange(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not create the importer client.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        description="Clients belong to the active workspace and scope the register and its exports."
        title="New importer client"
      >
        <div className="space-y-3 px-4 py-4">
          {error ? <Alert tone="error">{error}</Alert> : null}
          <div className="space-y-1">
            <Label htmlFor="client-name">Client name</Label>
            <Input
              id="client-name"
              onChange={(event) => setName(event.currentTarget.value)}
              placeholder="Nairobi Retail Ltd"
              value={name}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="client-email">Contact email (optional)</Label>
            <Input
              id="client-email"
              onChange={(event) => setEmail(event.currentTarget.value)}
              placeholder="ops@example.co.ke"
              type="email"
              value={email}
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-stone-100 pt-3">
            <Button onClick={() => onOpenChange(false)} size="small" variant="ghost">
              Cancel
            </Button>
            <Button disabled={saving} onClick={() => void submit()} size="small">
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              Create client
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
