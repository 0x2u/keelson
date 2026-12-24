"use client";

import { ArrowUpRightIcon, CheckIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { moveGithubHookAction, removeGithubAppAction } from "@/app/github-actions";
import { refreshInstallationsAction } from "@/app/github-connect-actions";
import { GithubConnectForm } from "@/components/connections/GithubConnectForm";
import { ExternalLink, GithubMark, IntegrationCard, Panel } from "@/components/connections/parts";
import { ConfirmDialog } from "@/components/kit/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Fact, Facts } from "@/components/ui/data";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { appSettingsUrl, installationSettingsUrl, installUrl, type StaleHook } from "@/lib/github-connect-core";
import type { StatusView } from "@/lib/status-core";
import { toastCopy } from "@/lib/toast-core";
import { cn } from "@/lib/utils";

export interface InstalledRepoView {
  fullName: string;
  private: boolean;
}

export interface IntegrationApp {
  appId: string;
  slug: string | null;
  name: string | null;
  owner: { login: string; type: string } | null;
}

/** What is known of the App's installations: absent when GitHub could not be asked (`error` says why). */
export interface InstallationsView {
  installations: number;
  /** The accounts the App is installed on: each links to its installation's settings on GitHub, where repositories are added. */
  accounts: { id: number; login: string | null; type: string | null }[];
  repos: InstalledRepoView[];
  truncated: boolean;
  warnings: string[];
}

export interface GithubIntegrationCardProps {
  app: IntegrationApp | null;
  installations: InstallationsView | null;
  /** Why the installations could not be read (GitHub unreachable, credentials refused). */
  error: string | null;
  /** Set when GitHub sends the App's deliveries to another address than this dashboard's. */
  staleHook: StaleHook | null;
  /** Set when KEELSON_PUBLIC_URL is missing or not https: Connect GitHub is off and this says why. */
  publicUrlProblem: string | null;
  /** A webhook secret or an App already exists, so connecting replaces them. */
  replacing: boolean;
}

const WHAT_IS_REQUESTED =
  "Keelson asks GitHub for a private App owned by you with the least access it needs: read the code (Contents), read pull requests, write commit statuses, and read repository metadata and workflow runs. It listens to pushes, workflow runs and pull requests. Nothing else.";

function RefreshButton() {
  const [pending, startTransition] = useTransition();
  return (
    <Button size="sm" variant="ghost" loading={pending} onClick={() => startTransition(() => refreshInstallationsAction())}>
      <RefreshCwIcon aria-hidden />
      Refresh
    </Button>
  );
}

/** The App calls another address than this dashboard's: pushes deploy nothing here, and GitHub is the only one to know. */
function MoveHook({ hook }: { hook: StaleHook }) {
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, startTransition] = useTransition();
  function move() {
    startTransition(async () => {
      const result = await moveGithubHookAction();
      setError(result.error);
      if (result.ok) toast.success("GitHub now calls this dashboard");
    });
  }
  return (
    <Callout
      tone="warning"
      title="Pushes do not reach this dashboard"
      actions={
        <Button variant="primary" size="sm" loading={pending} onClick={move}>
          Send them here
        </Button>
      }
    >
      GitHub sends this App&apos;s deliveries to <span className="font-mono break-all">{hook.held}</span>, and this dashboard is served at{" "}
      <span className="font-mono break-all">{hook.expected}</span>. An App calls one address only: if another dashboard uses it, that one stops receiving them. Pushes made in the
      meantime are not replayed: deploy the latest commit from the service&apos;s page.
      {error && (
        <span role="alert" className="mt-2 block text-danger-text">
          {error}
        </span>
      )}
    </Callout>
  );
}

type StepState = "done" | "current" | "todo";

/** The way to a first deployment from GitHub, and where this dashboard stands on it. */
function Progress({ steps }: { steps: { title: string; state: StepState }[] }) {
  return (
    <ol className="grid gap-2 sm:grid-cols-3" aria-label="Steps">
      {steps.map((s, i) => (
        <li
          key={s.title}
          aria-current={s.state === "current" ? "step" : undefined}
          className={cn(
            "flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] shadow-[inset_0_0_0_1px_var(--line)]",
            s.state === "current" ? "bg-accent-soft font-medium text-fg shadow-[inset_0_0_0_1px_var(--accent)]" : s.state === "done" ? "bg-raised/50 text-muted" : "text-faint",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px]",
              s.state === "done" ? "bg-success text-white" : s.state === "current" ? "bg-accent text-on-accent" : "bg-raised shadow-[inset_0_0_0_1px_var(--line-strong)]",
            )}
          >
            {s.state === "done" ? <CheckIcon className="size-3" strokeWidth={3} /> : i + 1}
          </span>
          <span className="min-w-0">
            {s.title}
            <span className="sr-only">{s.state === "done" ? " (done)" : s.state === "current" ? " (next)" : ""}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * GitHub, in one card: Connect GitHub when nothing is set up, the way to install the App when it is not installed
 * anywhere yet, and the App with its repositories once it is. The manual credentials live under Advanced.
 */
export function GithubIntegrationCard({ app, installations, error, staleHook, publicUrlProblem, replacing }: GithubIntegrationCardProps) {
  const [confirming, setConfirming] = useState<"remove" | "replace" | null>(null);
  const [removing, startTransition] = useTransition();

  function remove() {
    startTransition(async () => {
      await removeGithubAppAction();
      setConfirming(null);
      toast.success(toastCopy.removed("GitHub App"));
    });
  }

  const installed = app !== null && installations !== null && installations.installations > 0;
  const settings = app?.slug ? appSettingsUrl(app.slug, app.owner) : null;
  const install = app?.slug ? installUrl(app.slug) : null;
  const status: StatusView =
    app === null ? { tone: "muted", label: "Not connected" } : installed && staleHook ? { tone: "warning", label: "Pushes not received" } : installed ? { tone: "success", label: "Connected" } : error ? { tone: "warning", label: "Not checked" } : { tone: "warning", label: "Not installed yet" };
  const steps: { title: string; state: StepState }[] = [
    { title: "Create the GitHub App", state: app === null ? "current" : "done" },
    { title: "Install it on repositories", state: app === null ? "todo" : installed ? "done" : "current" },
    { title: "Deploy a repository", state: installed ? "current" : "todo" },
  ];

  return (
    <IntegrationCard
      id="github"
      title="GitHub"
      status={status}
      description={
        app === null
          ? "Connect GitHub once and choose a repository from a list to deploy it. There is nothing to copy between GitHub and this dashboard."
          : "Keelson deploys from the pushes, finished workflows and pull requests of the repositories this App is installed on, as each project's file says. The server's agent downloads the source with a short-lived token and builds it with Docker."
      }
      footer={
        app === null ? undefined : (
          <>
            {installed &&
              installations?.accounts.map((a) => {
                const href = installationSettingsUrl(a);
                return href ? (
                  <Button key={a.id} size="sm" asChild>
                    <a href={href} target="_blank" rel="noreferrer noopener">
                      Manage repositories{a.login ? ` of ${a.login}` : ""} on GitHub <ArrowUpRightIcon aria-hidden />
                    </a>
                  </Button>
                ) : null;
              })}
            <RefreshButton />
            <span className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirming("replace")}>
                Create a new App instead
              </Button>
              <Button size="sm" variant="danger-ghost" onClick={() => setConfirming("remove")}>
                Disconnect
              </Button>
            </span>
          </>
        )
      }
    >
      <Progress steps={steps} />

      {app === null ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Panel className="text-[13px] leading-5 text-muted">{WHAT_IS_REQUESTED}</Panel>
          <GithubConnectForm replacing={replacing} disabledReason={publicUrlProblem} />
        </div>
      ) : (
        <>
          <Facts columns={4}>
            <Fact label="App">
              <span className="font-medium">{app.name ?? app.slug ?? `App ${app.appId}`}</span>
            </Fact>
            <Fact label="Owner">{app.owner ? <>owned by {app.owner.login}</> : <span className="text-faint">Not known</span>}</Fact>
            <Fact label="App ID">
              <span className="font-mono">{app.appId}</span>
            </Fact>
            <Fact label="On GitHub">{settings ? <ExternalLink href={settings}>Settings on GitHub</ExternalLink> : <span className="text-faint">Name not known</span>}</Fact>
          </Facts>

          {staleHook && <MoveHook hook={staleHook} />}

          {error && (
            <Callout tone="danger" title="Could not ask GitHub about the installations">
              {error}
            </Callout>
          )}

          {!error && !installed && (
            <Callout
              tone="info"
              title="Install the App to choose repositories"
              actions={
                install ? (
                  <Button variant="primary" size="sm" asChild>
                    <a href={install}>Install the App on GitHub</a>
                  </Button>
                ) : undefined
              }
            >
              The App exists but is not installed anywhere yet. Install it on your account or organization, on all repositories or only the ones you deploy; GitHub brings you back
              here afterwards.
              {!install && <span className="mt-2 block">This App&apos;s name is not known: set it in the manual setup below.</span>}
            </Callout>
          )}

          {installed && installations && (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[13px] font-medium text-fg">
                  {installations.repos.length === 0
                    ? "The App is installed, but on no repository yet."
                    : `${installations.repos.length}${installations.truncated ? "+" : ""} installed ${installations.repos.length === 1 ? "repository" : "repositories"}`}
                </p>
                <Button size="xs" variant="link" asChild>
                  <Link href="/projects/new">Deploy one in a new project</Link>
                </Button>
              </div>
              {installations.repos.length > 0 && (
                <ul className="grid max-h-72 overflow-y-auto rounded-xl bg-sunken/60 p-1.5 shadow-[inset_0_0_0_1px_var(--line)] sm:grid-cols-2" aria-label="Repositories">
                  {installations.repos.map((r) => (
                    <li key={r.fullName} className="flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-raised/60">
                      <GithubMark className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg">{r.fullName}</span>
                      {r.private && (
                        <Badge tone="muted">
                          <LockIcon aria-hidden /> private
                        </Badge>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {installations.truncated && <p className="text-xs text-muted">Only the first 500 repositories are listed.</p>}
              {installations.warnings.map((w) => (
                <Callout key={w} tone="warning">
                  {w}
                </Callout>
              ))}
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirming === "remove"}
        onOpenChange={(open) => setConfirming(open ? "remove" : null)}
        title="Disconnect the GitHub App"
        description="The stored key is deleted, with the webhook secret that came with the App, and its deliveries stop being believed. Delete the App, or its private key, on GitHub too if you no longer need it."
        confirmLabel="Disconnect"
        destructive
        pending={removing}
        onConfirm={remove}
      />

      <Dialog open={confirming === "replace"} onOpenChange={(open) => setConfirming(open ? "replace" : null)}>
        <DialogContent size="lg">
          <DialogHeader title="Create a new GitHub App" description={WHAT_IS_REQUESTED} />
          <DialogBody>
            <GithubConnectForm replacing disabledReason={publicUrlProblem} />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </IntegrationCard>
  );
}
