"use client";

import { LaptopIcon } from "lucide-react";
import Link from "next/link";
import { ActionError } from "@/components/kit/actions";
import { SuccessCard, WizardCard } from "@/components/servers/install";
import { Points } from "@/components/servers/parts";
import { useConnectCode } from "@/components/servers/useConnectCode";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";

/**
 * Adds a computer behind NAT (a Mac, a laptop) that connects out and does not serve traffic: one line to run there, a code
 * that works once and expires, and the card notices by itself when the machine has connected.
 */
export function ConnectMachine() {
  const { code, error, pending, create, progress, expired } = useConnectCode("machine");
  if (progress?.connected) {
    return (
      <SuccessCard
        title={`${progress.name} connected`}
        actions={
          <Button variant="primary" asChild>
            <Link href={`/servers/${encodeURIComponent(progress.serverId)}`}>Open {progress.name}</Link>
          </Button>
        }
      >
        The machine is online. Choose it under <em>Build on</em> in a service&apos;s Source page; it builds images and the dashboard sends them to the server that runs the service.
      </SuccessCard>
    );
  }
  const waiting = code !== null && !expired;
  return (
    <WizardCard
      title="A computer that connects to Keelson"
      description="A Mac, a laptop or any PC with Docker, even behind a home router: its agent opens one connection out to this dashboard, nothing is opened on the machine's side. It does not serve traffic: it builds images, which the dashboard sends to your servers."
      footer={
        <Button type="button" onClick={create} loading={pending} variant={waiting ? "secondary" : "primary"}>
          <LaptopIcon />
          {code ? "Make another code" : "Make a code"}
        </Button>
      }
    >
      <Points items={["Docker must be running on that computer (on a Mac, Docker Desktop open)."]} />
      {error && <ActionError error={error} />}
      {waiting && (
        <div className="grid gap-3">
          <p className="text-[13px] font-medium">Run this in a terminal on the computer:</p>
          <CodeBlock value={code.line} label="the command" wrap />
          <p role="status" className="flex items-center gap-3 text-[13px] text-muted">
            <StatusDot tone="info" live />
            Waiting for the machine to connect…
          </p>
          <p className="text-xs leading-5 text-muted">
            The code works once and expires in 30 minutes. The machine then keeps its own credential; remove the machine here to revoke it. The agent runs in the foreground (stop it with Ctrl-C) and keeps its files in <span className="font-mono">~/.keelson</span>.
          </p>
        </div>
      )}
      {code && expired && (
        <Callout tone="warning" title="The code expired">
          Make a new one: a code works for 30 minutes and once.
        </Callout>
      )}
    </WizardCard>
  );
}
