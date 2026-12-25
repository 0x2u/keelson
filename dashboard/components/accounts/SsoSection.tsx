"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { toast } from "sonner";
import { removeSsoAction, saveSsoAction } from "@/app/sso-actions";
import { PasswordField } from "@/components/auth/forms";
import { ActionError, ConfirmDialog } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { CopyField } from "@/components/ui/code";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Field, SwitchField, TextField } from "@/components/ui/form";
import type { SsoErrors } from "@/lib/sso-core";

export interface SsoView {
  name: string;
  issuer: string;
  clientId: string;
  only: boolean;
  trustEmail: boolean;
}

/** The identity provider accounts may sign in with. `redirect` is where it sends people back; null while the dashboard has no https address. */
export function SsoSection({ sso, redirect }: { sso: SsoView | null; redirect: string | null }) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const remove = () =>
    start(async () => {
      const state = await removeSsoAction(password);
      setPassword("");
      setError(state.error ?? state.password ?? null);
      if (!state.ok) return;
      setRemoving(false);
      toast.success("Single sign-on removed");
    });
  return (
    <Card>
      <CardHeader
        title="Single sign-on"
        description={
          sso
            ? `Accounts sign in with ${sso.name}, matched by their email address.${sso.only ? " It is the only way in, but for the owner." : " Their passwords and passkeys work too."}`
            : "Let accounts sign in with the identity provider of your organization: Google, Microsoft, Okta, Keycloak, or any that speaks OpenID Connect."
        }
        actions={
          <div className="flex items-center gap-2">
            {sso && <StatusBadge view={{ tone: "success", label: "On" }} />}
            {sso && (
              <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>
                Remove
              </Button>
            )}
            <Button size="sm" onClick={() => setEditing(true)} disabled={redirect === null}>
              {sso ? "Edit" : "Set up"}
            </Button>
          </div>
        }
      />
      {redirect === null && <p className="border-t px-4 py-3 text-[13px] text-muted">The provider must know where to send people back: serve the dashboard over https and set KEELSON_PUBLIC_URL to its address.</p>}
      {redirect !== null && (
        <Dialog open={editing} onOpenChange={setEditing}>
          <DialogContent size="lg">{editing && <SsoForm sso={sso} redirect={redirect} onDone={() => setEditing(false)} />}</DialogContent>
        </Dialog>
      )}
      <ConfirmDialog
        open={removing}
        onOpenChange={(open) => {
          if (open) return;
          setRemoving(false);
          setPassword("");
          setError(null);
        }}
        title="Remove single sign-on?"
        description="Whoever signed in with it is signed out. An account that never had a password needs a link to set one."
        confirmLabel="Remove"
        destructive
        pending={pending}
        error={error}
        onConfirm={remove}
      >
        <PasswordField id="sso-remove-password" name="password" label="Your password" value={password} onChange={setPassword} autoComplete="current-password" />
      </ConfirmDialog>
    </Card>
  );
}

function SsoForm({ sso, redirect, onDone }: { sso: SsoView | null; redirect: string; onDone: () => void }) {
  const id = useId();
  const [name, setName] = useState(sso?.name ?? "");
  const [issuer, setIssuer] = useState(sso?.issuer ?? "");
  const [clientId, setClientId] = useState(sso?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [only, setOnly] = useState(sso?.only ?? false);
  const [trustEmail, setTrustEmail] = useState(sso?.trustEmail ?? false);
  const [errors, setErrors] = useState<SsoErrors>({});
  const [password, setPassword] = useState("");
  const [refused, setRefused] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRefused(password === "" ? "Enter your password" : undefined);
    if (password === "") return;
    start(async () => {
      const state = await saveSsoAction({ name, issuer, clientId, clientSecret, only, trustEmail }, password);
      setErrors(state.errors ?? {});
      setError(state.error);
      setRefused(state.password);
      setPassword("");
      if (!state.ok) return;
      toast.success(`Accounts can sign in with ${name.trim()}`);
      onDone();
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogHeader title="Single sign-on" description="Register this dashboard at your provider as a web application, with the address below, and copy what it gives you." />
      <DialogBody className="grid gap-5">
        <Field id={`${id}-redirect`} label="Redirect address, to give to the provider" group>
          <CopyField value={redirect} label="redirect address" />
        </Field>
        <div className="grid items-start gap-5 sm:grid-cols-2">
          <TextField id={`${id}-name`} label="Name" hint="Shown on the sign-in button." placeholder="Google" error={errors.name} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" autoFocus />
          <TextField id={`${id}-issuer`} label="Issuer address" hint="Your provider's documentation has it." placeholder="https://accounts.google.com" error={errors.issuer} value={issuer} onChange={(e) => setIssuer(e.target.value)} autoComplete="off" mono />
          <TextField id={`${id}-client`} label="Client ID" error={errors.clientId} value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" mono />
          <TextField id={`${id}-secret`} label="Client secret" type="password" hint={sso ? "Leave empty to keep the stored one." : undefined} error={errors.clientSecret} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" mono />
        </div>
        <SwitchField id={`${id}-only`} label="The only way in" hint="Passwords and passkeys of accounts stop opening a session, and those they opened end. The owner's password always works." checked={only} onCheckedChange={setOnly} />
        <SwitchField id={`${id}-trust`} label="Accept addresses not marked as verified" hint="For a provider that never says it, such as Microsoft Entra. Only when nobody can choose their own address there: whoever has an account's address gets the account." checked={trustEmail} onCheckedChange={setTrustEmail} />
        <PasswordField id={`${id}-password`} name="password" label="Your password" hint="To confirm that it is you." error={refused} value={password} onChange={setPassword} autoComplete="current-password" />
        <ActionError error={error} />
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={pending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
