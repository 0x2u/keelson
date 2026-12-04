"use client";

import { CheckIcon, InfoIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Points } from "@/components/servers/parts";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { CopyField } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import type { InstallStage } from "@/lib/ssh-install";
import { cn } from "@/lib/utils";

// The pieces every way of adding (or updating) an agent shares: the outcome cards, what the install changes on the server,
// the host key to compare, and the stepper of a wizard.

/** Done: a check, a sentence, what is worth knowing, and the way on. */
export function SuccessCard({ title, children, notes = [], actions }: { title: ReactNode; children?: ReactNode; notes?: string[]; actions: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-start gap-4 px-6 pt-6 pb-4">
        <div className="min-w-0">
          <h2 role="status" className="text-lg font-semibold">
            {title}
          </h2>
          {children && <div className="mt-1 text-[13px] leading-5 text-muted">{children}</div>}
        </div>
      </div>
      {notes.length > 0 && (
        <CardBody>
          <p className="mb-2 text-[13px] font-medium">Worth knowing</p>
          <Points items={notes} />
        </CardBody>
      )}
      <CardFooter className="justify-start">{actions}</CardFooter>
    </Card>
  );
}

/** The server is registered: what the installer wants the operator to know, and the way to the server. */
export function InstallSuccess({ serverId, notes }: { serverId: string; notes: string[] }) {
  return (
    <SuccessCard
      title="Server added"
      notes={notes}
      actions={
        <Button variant="primary" asChild>
          <Link href={`/servers/${encodeURIComponent(serverId)}`}>Open the server</Link>
        </Button>
      }
    >
      The agent is installed, answers over mutual TLS, and is saved here. The secrets it uses are stored encrypted and are not shown again.
    </SuccessCard>
  );
}

/** What went wrong at a given stage, and what to do about it. */
function stageHelp(stage: InstallStage | undefined, agentPort: string): ReactNode {
  switch (stage) {
    case "hostkey":
      return "The server's host key is no longer the one you confirmed. Do not retry yet: check that you are talking to your own server, and that it was not reinstalled or replaced. Then start over to confirm its key again.";
    case "auth":
      return "Nothing was installed. Go back to correct the user, the key or password, or the key's passphrase.";
    case "sudo":
      return "This user needs sudo to install the agent, and sudo asked for a password. Go back and enter the sudo password, or connect as root.";
    case "prerequisites":
      return "The server is missing something the agent needs, named above. Install it (Docker, for example), then try again.";
    case "connect":
      return "The dashboard could not reach the server over SSH. Check the address and the SSH port, and that no firewall blocks this dashboard.";
    case "upload":
    case "install":
      return "The installer stopped part-way. Trying again is safe: it can be run again on the same server.";
    case "verify":
      return `The agent is installed but this dashboard cannot reach it. Most often the agent's port (${agentPort || "7443"}) is closed to this dashboard's address. Open it in the server's firewall, then try again: the installer can be run again safely.`;
    default:
      return null;
  }
}

/** A failed install or import: the message, then help for the stage it failed at. The caller gives the buttons. */
export function InstallFailure({ message, stage, agentPort, title = "The server was not added", children }: { message: string; stage?: InstallStage; agentPort: string; title?: string; children?: ReactNode }) {
  const help = stageHelp(stage, agentPort);
  return (
    <Callout tone="danger" title={title}>
      <span className="block font-mono text-xs break-words text-fg">{message}</span>
      {help && <span className="mt-2 block">{help}</span>}
      {children && <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>}
    </Callout>
  );
}

/** What installing the agent changes on the server, said before anything is sent. */
export function WhatThisDoes({ ssh }: { ssh?: boolean }) {
  return (
    <section aria-labelledby="what-this-does" className="rounded-xl bg-raised/50 p-4 shadow-[inset_0_0_0_1px_var(--line)]">
      <h3 id="what-this-does" className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold">
        <InfoIcon aria-hidden className="size-4 text-info-text" />
        What this does
      </h3>
      <Points
        items={[
          "Installs the Keelson agent binary and runs it as a systemd service.",
          <>
            Creates an unprivileged <code className="font-mono text-xs text-fg">keelson</code> account in the docker group. Docker access is root-equivalent on the host: anyone who controls this dashboard has root on the server.
          </>,
          "Creates TLS certificates for mutual TLS between this dashboard and the agent.",
          "Optionally opens the agent port in the firewall for this dashboard's address.",
        ]}
      />
      <p className="mt-3 text-xs leading-5 text-muted">
        To remove it later, run <code className="font-mono text-fg">sudo keelson-agent uninstall --purge</code> on the server.
        {ssh && " The SSH credentials are used for this one install and are never stored."}
      </p>
    </section>
  );
}

/** The server's SSH host key fingerprint, to compare with the server's own before any login is sent. */
export function HostKeyConfirm({ host, port, fingerprint }: { host: string; port: string; fingerprint: string }) {
  return (
    <div className="grid gap-4">
      <p className="text-[13px]">
        <span className="text-muted">Server </span>
        <span className="font-mono">
          {host}
          {port !== "22" && `:${port}`}
        </span>
      </p>
      <div className="grid gap-2">
        <p className="text-[13px] font-medium">SSH host key fingerprint</p>
        <CopyField value={fingerprint} label="the fingerprint" />
      </div>
      <div className="space-y-2 text-[13px] leading-5 text-muted">
        <p>
          Compare it with the server&apos;s own: run <code className="font-mono text-xs text-fg">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> on it, or look in your provider&apos;s console. If they match, you are talking to your server and not to someone in between.
        </p>
        <p>If you cannot check, this is the same trust as the first time you run ssh to a new machine.</p>
      </div>
    </div>
  );
}

/** The steps of a wizard as a horizontal track: done ones checked, the current one filled. */
export function Stepper<T extends string>({ steps, current }: { steps: readonly { id: T; label: string }[]; current: T }) {
  const at = steps.findIndex((s) => s.id === current);
  return (
    <ol className="flex items-center gap-2 text-[13px]" aria-label="Steps">
      {steps.map((s, i) => (
        <li key={s.id} aria-current={i === at ? "step" : undefined} className="flex items-center gap-2">
          <span
            className={cn(
              "flex size-6 items-center justify-center rounded-full text-xs font-semibold tabular",
              i < at && "bg-success-soft text-success-text",
              i === at && "bg-accent text-on-accent",
              i > at && "bg-raised text-faint shadow-[inset_0_0_0_1px_var(--line-strong)]",
            )}
          >
            {i < at ? <CheckIcon aria-hidden className="size-3.5" strokeWidth={3} /> : i + 1}
          </span>
          <span className={cn(i === at ? "font-medium text-fg" : "text-muted")}>{s.label}</span>
          {i < steps.length - 1 && <span aria-hidden className={cn("mx-1 hidden h-px w-8 sm:block", i < at ? "bg-success/50" : "bg-line-strong")} />}
        </li>
      ))}
    </ol>
  );
}

/** A card whose head is a wizard's stepper with its title. */
export function WizardCard({ stepper, title, description, children, footer }: { stepper?: ReactNode; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <Card>
      {stepper && <div className="border-b px-5 py-3.5">{stepper}</div>}
      <CardHeader title={title} description={description} className="pt-5" />
      <CardBody className="grid gap-6">{children}</CardBody>
      {footer && <CardFooter>{footer}</CardFooter>}
    </Card>
  );
}
