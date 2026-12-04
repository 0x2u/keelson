"use client";

import { browserSupportsWebAuthn, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { FingerprintIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { deletePasskeyAction } from "@/app/auth-actions";
import { PublicUrlHelp } from "@/components/repository/PublicUrlHelp";
import { PasswordConfirmDialog } from "@/components/security/PasswordConfirmDialog";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardList, CardRow } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/form";
import { RelativeTime } from "@/components/ui/time";
import { toastCopy } from "@/lib/toast-core";
import { parseUserAgent } from "@/lib/user-agent";

export interface PasskeyView {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  transports: string[];
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error : null;
    throw new Error(message ?? `The server answered ${res.status}.`);
  }
  return data as T;
}

export function PasskeysSection({ available, passkeys }: { available: boolean; passkeys: PasskeyView[] }) {
  const count = passkeys.length;
  return (
    <Card data-factor="passkeys" data-state={count > 0 ? "on" : "off"}>
      <CardHeader
        title="Passkeys"
        description="A key stored on your device or security key, unlocked with its fingerprint, face or PIN. It signs you in without a password, and it cannot be phished."
        actions={
          available ? (
            <StatusBadge view={count > 0 ? { tone: "success", label: count === 1 ? "1 passkey" : `${count} passkeys` } : { tone: "muted", label: "None yet" }} />
          ) : (
            <StatusBadge view={{ tone: "muted", label: "Unavailable" }} />
          )
        }
      />
      {!available ? (
        <CardBody className="border-t pt-4">
          <PublicUrlHelp
            why={
              <>
                Passkeys are off: browsers only allow them on a secure address, and this dashboard has no https address (<Code>KEELSON_PUBLIC_URL</Code> is not set).
              </>
            }
            without="Your password and an authenticator app work without them."
          />
        </CardBody>
      ) : count === 0 ? (
        <div className="border-t">
          <EmptyState
            icon={<FingerprintIcon />}
            title="No passkeys yet"
            description="Add one to sign in with your device instead of typing a password and a code."
            actions={<AddPasskey primary />}
          />
        </div>
      ) : (
        <>
          <CardList>
            {passkeys.map((p) => (
              <CardRow key={p.id} data-passkey={p.id} className="flex-wrap gap-y-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-fg">{p.name}</p>
                  <p className="text-xs text-muted">
                    Added <RelativeTime at={p.createdAt} /> · Last used {p.lastUsedAt === null ? "never" : <RelativeTime at={p.lastUsedAt} />}
                  </p>
                </div>
                {p.transports.length > 0 && (
                  <div className="flex flex-wrap gap-1" aria-label="Transports">
                    {p.transports.map((t) => (
                      <Badge key={t} tone="outline" className="font-mono">
                        {t}
                      </Badge>
                    ))}
                  </div>
                )}
                <PasswordConfirmDialog
                  title={`Remove passkey "${p.name}"`}
                  description="This passkey will no longer sign in to this dashboard. The key stays on your device until you delete it there. If it is your only second factor, your password alone will protect this dashboard again."
                  confirmLabel="Remove passkey"
                  successMessage={toastCopy.removed("passkey")}
                  destructive
                  action={deletePasskeyAction.bind(null, p.id)}
                  trigger={
                    <Button variant="danger-ghost" size="sm" aria-label={`Remove passkey ${p.name}`}>
                      <Trash2Icon /> Remove
                    </Button>
                  }
                />
              </CardRow>
            ))}
          </CardList>
          <div className="flex justify-end border-t px-5 py-3">
            <AddPasskey />
          </div>
        </>
      )}
    </Card>
  );
}

function AddPasskey({ primary = false }: { primary?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Passkey");
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function onOpenChange(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (!next) return;
    setError(null);
    setNote(null);
    setSupported(browserSupportsWebAuthn());
    const device = parseUserAgent(navigator.userAgent);
    setName(device === "Unknown browser" ? "Passkey" : device);
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = name.trim() || "Passkey";
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const optionsJSON = await postJson<PublicKeyCredentialCreationOptionsJSON>("/api/auth/passkey/register/options");
      const response = await startRegistration({ optionsJSON });
      await postJson<{ ok: true }>("/api/auth/passkey/register/verify", { response, name: label });
      setOpen(false);
      toast.success(toastCopy.added(`passkey ${label}`));
      router.refresh();
    } catch (e) {
      const kind = typeof e === "object" && e !== null && "name" in e && typeof e.name === "string" ? e.name : "";
      if (kind === "NotAllowedError") {
        setNote("Nothing was added: the request was cancelled or timed out. You can try again when you are ready.");
      } else if (kind === "InvalidStateError") {
        setError("This device already has a passkey for Keelson. Remove the old one first, or use another device or security key.");
      } else {
        setError(e instanceof Error ? e.message : "Could not add the passkey.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <Button variant={primary ? "primary" : "secondary"} size="sm" onClick={() => onOpenChange(true)}>
        <PlusIcon /> Add a passkey
      </Button>
      <DialogContent>
        <form onSubmit={register} noValidate className="flex min-h-0 flex-col">
          <DialogHeader title="Add a passkey" description="Give it a name you will recognise, then follow your browser's prompt." />
          <DialogBody className="grid gap-4">
            {!supported && (
              <Callout tone="danger" title="This browser does not support passkeys">
                Try a current version of Chrome, Edge, Firefox or Safari.
              </Callout>
            )}
            <TextField id={`${id}-name`} label="Name" optional hint={note ?? undefined} error={error ?? undefined} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus />
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy} disabled={!supported}>
              {busy ? "Waiting for your device…" : "Add passkey"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
