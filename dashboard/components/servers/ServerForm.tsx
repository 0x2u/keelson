"use client";

import Link from "next/link";
import { useActionState } from "react";
import { toast } from "sonner";
import { createServerAction, updateServerAction, type ServerFormState } from "@/app/actions";
import { StepUpAction } from "@/components/kit/actions";
import { Fold } from "@/components/servers/parts";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, SecretField, TextAreaField, TextField } from "@/components/ui/form";
import { toastCopy } from "@/lib/toast-core";

interface Initial {
  name: string;
  url: string;
  caCert: string;
  clientCert: string;
  canDeploy: boolean;
  hasClientKey: boolean;
  publicIp: string;
}

/** Add (no `serverId`) or edit one server. Secrets are write-only: never shown again. */
export function ServerForm({ serverId, initial }: { serverId?: string; initial?: Initial }) {
  const editing = serverId !== undefined;
  const bound = editing ? updateServerAction.bind(null, serverId) : createServerAction;

  async function submit(prev: ServerFormState, form: FormData): Promise<ServerFormState> {
    // On success the action redirects and hands back no state; any state means it failed.
    const result: ServerFormState | undefined = await bound(prev, form);
    if (result === undefined) {
      toast.success(toastCopy[editing ? "saved" : "added"](String(form.get("name") || "server")));
      return {};
    }
    return result;
  }

  const [state, action, pending] = useActionState<ServerFormState, FormData>(submit, {});
  const v = state.values ?? initial;
  const e = state.errors ?? {};
  // Remount the inputs when a failed submit hands back values to show.
  const formKey = state.values ? JSON.stringify(state.values) : "initial";
  const tlsFilled = Boolean(v?.caCert || v?.clientCert || initial?.hasClientKey || e.caCert || e.clientCert || e.clientKey);

  return (
    <form action={action} key={formKey} className="grid gap-5" noValidate>
      {state.message && (
        <Callout tone="danger" title="The agent did not accept these settings" actions={<StepUpAction error={state.message} />}>
          {state.message}. Check that the agent is running, that the URL is reachable from this dashboard, and that the token matches the agent&apos;s token file.
        </Callout>
      )}

      <Card>
        <CardHeader title="Connection" description="How this dashboard reaches the agent. It checks that the agent answers before saving." />
        <CardBody className="grid gap-5">
          <TextField id="name" label="Name" hint="Shown in lists and in the header. Letters, digits and dashes read best." error={e.name} defaultValue={v?.name} maxLength={60} placeholder="vps-1" />
          <TextField id="url" type="url" inputMode="url" label="Agent URL" hint="Where the agent listens, as seen from this dashboard." error={e.url} defaultValue={v?.url} placeholder="https://agent.example.com" mono />
          <TextField
            id="publicIp"
            label="Public address"
            optional
            hint="The address domains of this server must point at. Leave it empty to use the agent URL's host, or what that name resolves to. Set it when the agent is reached over a private network, a tunnel or a name with several addresses."
            error={e.publicIp}
            defaultValue={v?.publicIp}
            placeholder="203.0.113.7"
            mono
          />
          {editing ? (
            <SecretField id="token" label="API token" isSet error={e.token} hint="The agent's token file value, used to read. It is never shown again. Replace it only after changing it on the agent." />
          ) : (
            <TextField id="token" type="password" label="API token" hint="The contents of the agent's --token-file, at least 32 characters. It is used to read, and is never shown again." error={e.token} />
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Deploy access" description="Without deploy access this server is read-only: you can see everything, but not deploy, roll back or run jobs." />
        <CardBody>
          <SecretField
            id="deploySecret"
            label="Deploy access secret"
            optional
            isSet={Boolean(editing && initial?.canDeploy)}
            error={e.deploySecret}
            hint="At least 32 characters, different from the API token. Write-only: leave empty to keep the current value."
            extra={editing && initial?.canDeploy ? <CheckboxField id="removeDeploySecret" label="Remove the deploy access and make this server read-only" className="mt-2" /> : null}
          />
        </CardBody>
      </Card>

      <Fold title="Mutual TLS" summary="Only for a private CA or an agent that requires client certificates." defaultOpen={tlsFilled}>
        <div className="grid gap-5 px-5 py-5">
          <TextAreaField id="caCert" label="CA certificate" optional hint="PEM. Only if the agent's certificate is not from a public CA." error={e.caCert} defaultValue={v?.caCert} mono />
          <TextAreaField id="clientCert" label="Client certificate" optional hint="PEM. Only if the agent requires mutual TLS." error={e.clientCert} defaultValue={v?.clientCert} mono />
          <SecretField id="clientKey" label="Client private key" optional multiline isSet={Boolean(editing && initial?.hasClientKey)} error={e.clientKey} hint="PEM. Goes with the client certificate. Write-only: leave empty to keep the current key." />
        </div>
      </Fold>

      <div className="flex justify-end gap-2">
        <Button asChild variant="ghost">
          <Link href={editing ? `/servers/${encodeURIComponent(serverId)}` : "/servers"}>Cancel</Link>
        </Button>
        <Button type="submit" variant="primary" loading={pending}>
          {pending ? "Checking the agent…" : editing ? "Save changes" : "Add server"}
        </Button>
      </div>
    </form>
  );
}
