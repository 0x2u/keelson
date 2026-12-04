"use client";

import { useActionState, useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { removeGithubAppAction, saveGithubAppAction, type GithubState } from "@/app/github-actions";
import { ExternalLink, IntegrationCard, Panel, Step, Steps, Term } from "@/components/connections/parts";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Fact, Facts } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { TextAreaField, TextField } from "@/components/ui/form";
import { RelativeTime } from "@/components/ui/time";
import { toastCopy } from "@/lib/toast-core";

const NEW_APP = "https://github.com/settings/apps/new";

function CredentialsForm({ onDone, onCancel }: { onDone?: () => void; onCancel?: () => void }) {
  const [state, action, pending] = useActionState<GithubState, FormData>(saveGithubAppAction, {});
  const id = useId();

  useEffect(() => {
    if (state.ok) {
      toast.success(toastCopy.saved("GitHub App"));
      onDone?.();
    }
  }, [state, onDone]);

  return (
    <form action={action} noValidate className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id={`${id}-app`} name="appId" label="App ID" inputMode="numeric" autoComplete="off" placeholder="123456" mono />
        <TextField
          id={`${id}-slug`}
          name="slug"
          label="App name"
          optional
          hint={<>The last part of the App&apos;s address, github.com/apps/&lt;name&gt;. Left empty, it is read from GitHub.</>}
          autoComplete="off"
          placeholder="my-deploy-app"
          mono
        />
      </div>
      <TextAreaField
        id={`${id}-key`}
        name="privateKey"
        label="Private key"
        hint="The .pem file GitHub downloads when you generate a private key. Stored encrypted on this dashboard and never shown again."
        autoComplete="off"
        spellCheck={false}
        rows={4}
        placeholder={"-----BEGIN RSA PRIVATE KEY-----\n…"}
        mono
      />
      {state.error && (
        <Callout tone="danger" title="That App was not accepted" actions={<StepUpAction error={state.error} />}>
          {state.error}
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={pending}>
          Save the App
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

/**
 * The GitHub App entered by hand, for a dashboard that did not create it. Its private key is write-only: once saved, the page
 * can say only that one is set, and shows the App ID.
 */
export function GithubAppCard({ app, webhookSecretSet }: { app: { appId: string; slug: string | null; createdAt: number } | null; webhookSecretSet: boolean }) {
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, startTransition] = useTransition();

  function remove() {
    startTransition(async () => {
      await removeGithubAppAction();
      setConfirming(false);
      toast.success(toastCopy.removed("GitHub App"));
    });
  }

  return (
    <IntegrationCard
      title="GitHub App"
      status={app ? { tone: "success", label: "Configured" } : { tone: "muted", label: "Not set up" }}
      description={
        <>
          The App lets this dashboard read the repositories it is installed on and hear their pushes and pull requests. A project deploys from them as its file says: its{" "}
          <span className="font-mono">source:</span> names the repository and its services&apos; <span className="font-mono">on:</span> say which events deploy.
        </>
      }
      footer={
        app && !replacing ? (
          <>
            <Button size="sm" onClick={() => setReplacing(true)}>
              Replace the credentials
            </Button>
            <Button size="sm" variant="danger-ghost" onClick={() => setConfirming(true)}>
              Remove
            </Button>
          </>
        ) : undefined
      }
    >
      <Callout tone="warning" title="A deployment builds the repository's code on the target server">
        Anyone who can push to a branch a project deploys from, or open a pull request from a branch of the same repository, can run code there. Pull requests from forks never
        deploy. The private key is stored encrypted and only used from this dashboard&apos;s server.
      </Callout>

      {app && !replacing ? (
        <>
          <Facts columns={3}>
            <Fact label="App ID">
              <span className="font-mono">{app.appId}</span>
            </Fact>
            <Fact label="App">{app.slug ? <ExternalLink href={`https://github.com/settings/apps/${app.slug}`}>{app.slug}</ExternalLink> : <span className="text-faint">Name not known</span>}</Fact>
            <Fact label="Saved">
              <RelativeTime at={app.createdAt} />
            </Fact>
          </Facts>
          <p className="text-[13px] text-muted">The private key set on this dashboard cannot be shown again.</p>
          {!webhookSecretSet && (
            <Callout tone="warning" title="The webhook secret is not set up">
              The App&apos;s webhook is verified with a webhook secret: generate one in the GitHub webhook card below, then paste it into the App&apos;s settings.
            </Callout>
          )}
        </>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Panel>
            <p className="mb-3 text-[13px] font-medium text-fg">Create the App with the least access it needs</p>
            <Steps>
              <Step>
                Open <ExternalLink href={NEW_APP}>GitHub&apos;s new App page</ExternalLink>.
              </Step>
              <Step>
                Webhook: active, with the payload URL and the <Term>same secret</Term> as the GitHub webhook card below.
              </Step>
              <Step>
                Repository permissions: <Term>Contents</Term> read-only, <Term>Commit statuses</Term> read and write, <Term>Pull requests</Term> read-only, <Term>Metadata</Term>{" "}
                read-only (always on). Nothing else.
              </Step>
              <Step>
                Subscribe to events: <Term>Push</Term> and <Term>Pull request</Term>.
              </Step>
              <Step>Create it, generate a private key, and install the App on the repositories you deploy.</Step>
              <Step>Paste the App ID and the key here.</Step>
            </Steps>
          </Panel>
          <CredentialsForm onDone={() => setReplacing(false)} onCancel={replacing ? () => setReplacing(false) : undefined} />
        </div>
      )}
      <p className="text-xs text-faint">This dashboard uses github.com; GitHub Enterprise Server is not supported here yet.</p>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Remove the GitHub App"
        description="The stored key is deleted, with the webhook secret that came with the App. Delete the App, or its private key, on GitHub too if you no longer need it."
        confirmLabel="Remove GitHub App"
        destructive
        pending={removing}
        onConfirm={remove}
      />
    </IntegrationCard>
  );
}
