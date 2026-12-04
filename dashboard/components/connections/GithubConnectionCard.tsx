"use client";

import { useActionState, useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { connectGithubAction, disconnectGithubAction, type GithubState } from "@/app/github-actions";
import { ExternalLink, IntegrationCard, Panel, Step, Steps, Term } from "@/components/connections/parts";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/form";
import { toastCopy } from "@/lib/toast-core";

const NEW_TOKEN = "https://github.com/settings/personal-access-tokens/new";

function TokenForm({ onDone, onCancel }: { onDone?: () => void; onCancel?: () => void }) {
  const [state, action, pending] = useActionState<GithubState, FormData>(connectGithubAction, {});
  const id = useId();

  useEffect(() => {
    if (state.ok) {
      toast.success(toastCopy.done("added", "GitHub connection"));
      onDone?.();
    }
  }, [state, onDone]);

  return (
    <form action={action} noValidate className="grid content-start gap-4">
      <TextField
        id={id}
        name="token"
        label="Fine-grained access token"
        type="password"
        autoComplete="off"
        placeholder="github_pat_…"
        mono
        hint="Stored encrypted on this dashboard. It is only used to read from GitHub."
      />
      {state.error && (
        <Callout tone="danger" title="That token was not accepted" actions={<StepUpAction error={state.error} />}>
          {state.error}
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={pending}>
          Connect GitHub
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

/** A personal access token: read-only access to the repositories when no GitHub App is set up. */
export function GithubConnectionCard({ account }: { account: string | null }) {
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, startTransition] = useTransition();

  function disconnect() {
    startTransition(async () => {
      await disconnectGithubAction();
      setConfirming(false);
      toast.success(toastCopy.removed("GitHub connection"));
    });
  }

  return (
    <IntegrationCard
      title="GitHub token"
      status={account ? { tone: "success", label: "Connected" } : { tone: "muted", label: "Not connected" }}
      description="A personal access token lets this dashboard read your repositories (the pickers of a source, commits and CI runs) when no GitHub App is set up. Keelson only reads from GitHub with it, and never comments or changes anything there. With the GitHub App set up this token is optional."
      footer={
        account && !replacing ? (
          <>
            <Button size="sm" onClick={() => setReplacing(true)}>
              Replace the token
            </Button>
            <Button size="sm" variant="danger-ghost" onClick={() => setConfirming(true)}>
              Disconnect
            </Button>
          </>
        ) : undefined
      }
    >
      {account && !replacing ? (
        <p className="text-[13px] text-muted">
          Connected as <span className="font-medium text-fg">{account}</span>.
        </p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Panel>
            <p className="mb-3 text-[13px] font-medium text-fg">Create a token with the least access it needs</p>
            <Steps>
              <Step>
                Open <ExternalLink href={NEW_TOKEN}>GitHub&apos;s new fine-grained token page</ExternalLink>.
              </Step>
              <Step>Repository access: only the repositories you deploy.</Step>
              <Step>
                Permissions: <Term>Contents</Term>, <Term>Actions</Term> and <Term>Metadata</Term>, all set to read-only.
              </Step>
              <Step>
                Optional, for previews: <Term>Commit statuses</Term> set to read and write, so a pull request shows whether its preview is up. Without it previews still work and the
                status is simply not posted.
              </Step>
              <Step>Pick an expiry and generate it, then paste it here.</Step>
            </Steps>
          </Panel>
          <TokenForm onDone={() => setReplacing(false)} onCancel={replacing ? () => setReplacing(false) : undefined} />
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Disconnect GitHub"
        description="The stored token is deleted from this dashboard. Projects keep their source, but the repository pickers, commits and CI runs are hidden until you connect again. Revoke the token on GitHub too if you no longer need it."
        confirmLabel="Disconnect GitHub"
        destructive
        pending={disconnecting}
        onConfirm={disconnect}
      />
    </IntegrationCard>
  );
}
