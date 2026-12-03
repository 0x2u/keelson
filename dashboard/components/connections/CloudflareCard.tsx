"use client";

import { ArrowUpRightIcon, GlobeIcon } from "lucide-react";
import { useActionState, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { connectCloudflareAction, disconnectCloudflareAction, type CloudflareState } from "@/app/cloudflare-actions";
import { IntegrationCard, Panel, Step, Steps, Term } from "@/components/connections/parts";
import { StepUpAction } from "@/components/kit/actions";
import { PasswordConfirmDialog } from "@/components/security/PasswordConfirmDialog";
import { Button } from "@/components/ui/button";
import { Fact, Facts } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/form";
import { cloudflareTokenUrl } from "@/lib/cloudflare-core";
import { toastCopy } from "@/lib/toast-core";

export interface CloudflareView {
  connectedAt: number;
  /** The token's id at Cloudflare (not its value). */
  tokenId: string | null;
  expiresOn: string | null;
}

export interface CloudflareZones {
  names: string[];
  truncated: boolean;
}

function TokenForm({ onDone, onCancel, replacing }: { onDone?: () => void; onCancel?: () => void; replacing: boolean }) {
  const [state, action, pending] = useActionState<CloudflareState, FormData>(connectCloudflareAction, {});
  const id = useId();

  useEffect(() => {
    if (state.ok) {
      toast.success(toastCopy.added("Cloudflare connection"));
      onDone?.();
    }
  }, [state, onDone]);

  return (
    <form action={action} noValidate className="grid content-start gap-4">
      <TextField
        id={`${id}-token`}
        name="token"
        label="API token"
        type="password"
        autoComplete="off"
        placeholder="Paste the token"
        mono
        hint="Checked with Cloudflare before it is saved, then stored encrypted on this dashboard. It is never shown again and is only used from the server."
      />
      <TextField
        id={`${id}-password`}
        name="password"
        label="Current password"
        type="password"
        autoComplete="current-password"
        className="max-w-xs"
        hint={`${replacing ? "Replacing" : "Storing"} a token that can change your DNS asks for your password again.`}
      />
      {state.error && (
        <Callout tone="danger" title="Cloudflare was not connected" actions={<StepUpAction error={state.error} />}>
          {state.error}
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={pending}>
          {replacing ? "Replace the token" : "Connect Cloudflare"}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

/** The Cloudflare token the domain features use: its status, the zones it sees, and how to connect, replace or remove it. */
export function CloudflareCard({ connection, zones, error }: { connection: CloudflareView | null; zones: CloudflareZones | null; error: string | null }) {
  const [replacing, setReplacing] = useState(false);

  return (
    <IntegrationCard
      id="cloudflare"
      title="Cloudflare"
      status={connection ? (error ? { tone: "warning", label: "Connected, zones not listed" } : { tone: "success", label: "Connected" }) : { tone: "muted", label: "Not connected" }}
      description="Creates the DNS record of a route's host when you ask for it, and checks that the host works. Keelson creates the A or AAAA record of the host you give it and nothing else: a record that already exists with another value is only replaced after you confirm it by name, and no record is ever deleted on its own."
      footer={
        connection && !replacing ? (
          <>
            <Button size="sm" onClick={() => setReplacing(true)}>
              Replace the token
            </Button>
            <PasswordConfirmDialog
              trigger={
                <Button size="sm" variant="danger-ghost">
                  Disconnect
                </Button>
              }
              title="Disconnect Cloudflare"
              description="The stored token is deleted from this dashboard. DNS records it created stay where they are, but new domains are no longer created or checked at Cloudflare. Revoke the token at Cloudflare too if you no longer need it."
              confirmLabel="Disconnect"
              destructive
              action={disconnectCloudflareAction}
              successMessage={toastCopy.removed("Cloudflare connection")}
            />
          </>
        ) : undefined
      }
    >
      {connection && !replacing ? (
        <>
          <Facts columns={3}>
            <Fact label="Token">{connection.expiresOn ? <>Valid until {connection.expiresOn.slice(0, 10)}</> : "Valid, no expiry"}</Fact>
            <Fact label="Zones it sees">{zones ? `${zones.names.length}${zones.truncated ? "+" : ""} zone${zones.names.length === 1 ? "" : "s"}` : <span className="text-faint">Not listed</span>}</Fact>
            {connection.tokenId && (
              <Fact label="Token id at Cloudflare">
                <span className="font-mono text-xs">{connection.tokenId}</span>
              </Fact>
            )}
          </Facts>
          {error && (
            <Callout tone="warning" title="The zones could not be listed">
              {error}
            </Callout>
          )}
          {zones && zones.names.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Zones the token sees">
              {zones.names.map((name) => (
                <li key={name} className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-sunken px-2.5 font-mono text-[12.5px] text-fg shadow-[inset_0_0_0_1px_var(--line)]">
                  <GlobeIcon aria-hidden className="size-3.5 text-faint" />
                  {name}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Panel className="grid content-start gap-4">
            <Steps>
              <Step>
                <p className="mb-2">Open Cloudflare with the permissions already chosen: read the zones, edit DNS.</p>
                <Button asChild size="sm">
                  <a href={cloudflareTokenUrl()} target="_blank" rel="noreferrer noopener">
                    Create the token on Cloudflare <ArrowUpRightIcon aria-hidden />
                  </a>
                </Button>
              </Step>
              <Step>
                Press <Term>Continue to summary</Term>, then <Term>Create Token</Term>. Narrow it to the zones you serve there if you like.
              </Step>
              <Step>Paste the token here, with your password.</Step>
            </Steps>
          </Panel>
          <TokenForm replacing={connection !== null} onDone={() => setReplacing(false)} onCancel={replacing ? () => setReplacing(false) : undefined} />
        </div>
      )}
    </IntegrationCard>
  );
}
