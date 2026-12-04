"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { generateWebhookSecretAction, removeWebhookSecretAction } from "@/app/github-actions";
import { IntegrationCard, Panel } from "@/components/connections/parts";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Code, CopyField } from "@/components/ui/code";
import { FactRows } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { Label } from "@/components/ui/form";
import { RelativeTime } from "@/components/ui/time";
import { toastCopy } from "@/lib/toast-core";

/**
 * The webhook that lets GitHub tell this dashboard what happened to a repository. The secret is write-only: it is shown right
 * after it is generated, in this component's memory only, and afterwards the page can say only that one is set.
 */
export function GithubWebhookCard({ url, since }: { url: string | null; since: number | null }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"regenerate" | "remove" | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function generate() {
    startTransition(async () => {
      setError(null);
      try {
        const out = await generateWebhookSecretAction();
        setSecret(out.secret ?? null);
        if (out.error) setError(out.error);
      } catch {
        setError("Could not generate the secret. Try again.");
      }
      setConfirming(null);
    });
  }

  function remove() {
    startTransition(async () => {
      await removeWebhookSecretAction();
      setSecret(null);
      setConfirming(null);
      toast.success(toastCopy.removed("webhook secret"));
    });
  }

  const configured = since !== null;

  return (
    <IntegrationCard
      title="GitHub webhook"
      status={configured ? { tone: "success", label: "Secret set" } : { tone: "muted", label: "Not set up" }}
      description={
        <>
          Lets GitHub tell this dashboard that a branch or tag was pushed, a CI workflow succeeded, or a pull request was opened, updated or closed. The dashboard matches the
          repository to the projects whose file names it as <span className="font-mono">source:</span>, and deploys the services whose <span className="font-mono">on:</span>{" "}
          triggers say so; a closed pull request removes its preview. Every delivery is checked against a secret that only this dashboard and GitHub know.
        </>
      }
      footer={
        configured ? (
          <>
            <Button size="sm" onClick={() => setConfirming("regenerate")} disabled={pending}>
              Regenerate the secret
            </Button>
            <Button size="sm" variant="danger-ghost" onClick={() => setConfirming("remove")} disabled={pending}>
              Remove
            </Button>
          </>
        ) : (
          <Button size="sm" variant="primary" onClick={generate} loading={pending}>
            Generate a secret
          </Button>
        )
      }
    >
      {secret !== null && (
        <div className="grid gap-3">
          <Callout tone="warning" title="Copy the secret now">
            It is shown only this once and cannot be read back. If you lose it, generate a new one and paste it into GitHub again.
          </Callout>
          <div className="grid gap-2">
            <Label>Secret</Label>
            <CopyField value={secret} label="secret" />
          </div>
        </div>
      )}
      {error && (
        <Callout tone="danger" title="Could not set the secret" actions={<StepUpAction error={error} />}>
          {error}
        </Callout>
      )}
      {configured && secret === null && (
        <p className="text-[13px] text-muted">
          A secret is set, generated <RelativeTime at={since} className="text-fg" />. It cannot be shown again.
        </p>
      )}

      <Panel className="grid gap-4">
        <p className="text-[13px] font-medium text-fg">In the repository&apos;s settings on GitHub, under Webhooks, add a webhook with:</p>
        {url ? (
          <div className="grid gap-2">
            <Label>Payload URL</Label>
            <CopyField value={url} label="payload URL" />
          </div>
        ) : (
          <Callout tone="warning" title="Payload URL not known">
            This dashboard does not know its own address. Set KEELSON_PUBLIC_URL, or open this page through the address GitHub should call, then add <Code>/api/webhooks/github</Code> to it.
          </Callout>
        )}
        <FactRows
          rows={[
            { label: "Content type", value: <span className="font-mono">application/json</span> },
            { label: "Secret", value: "the secret generated on this card" },
            { label: "Active", value: "yes" },
          ]}
        />
        <div className="grid gap-1 text-[13px]">
          <p className="text-muted">Events</p>
          <p className="text-fg">
            Let me select individual events, then &ldquo;Pushes&rdquo;, &ldquo;Workflow runs&rdquo; and &ldquo;Pull requests&rdquo;. A GitHub App (its own settings, not a repository
            webhook) is created with the events it needs.
          </p>
        </div>
        <p className="text-xs text-faint">
          GitHub has to reach this address from the internet. If the dashboard is limited with KEELSON_ALLOWED_IPS, allow GitHub&apos;s webhook ranges too (listed at api.github.com/meta,
          under &ldquo;hooks&rdquo;).
        </p>
      </Panel>

      <ConfirmDialog
        open={confirming === "remove"}
        onOpenChange={(open) => setConfirming(open ? "remove" : null)}
        title="Remove the webhook secret"
        description="The dashboard stops believing the deliveries signed with this secret: what they would have deployed is not deployed until you set a secret up again."
        confirmLabel="Remove secret"
        destructive
        pending={pending}
        onConfirm={remove}
      />
      <ConfirmDialog
        open={confirming === "regenerate"}
        onOpenChange={(open) => setConfirming(open ? "regenerate" : null)}
        title="Regenerate the webhook secret"
        description="The current secret stops working at once. Deliveries from GitHub are refused until you paste the new secret into the webhook's settings there."
        confirmLabel="Regenerate"
        pending={pending}
        onConfirm={generate}
      />
    </IntegrationCard>
  );
}
