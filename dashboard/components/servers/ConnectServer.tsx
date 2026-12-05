"use client";

import { TerminalIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { connectAddressAction } from "@/app/relay-actions";
import { ActionError } from "@/components/kit/actions";
import { SuccessCard } from "@/components/servers/install";
import { Points } from "@/components/servers/parts";
import { useConnectCode } from "@/components/servers/useConnectCode";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { newProjectHref } from "@/lib/nav-core";
import { PUBLIC_URL_HOW } from "@/lib/public-url-help-core";

const DOES = [
  <>
    Downloads the Keelson agent from this dashboard and installs it as a <span className="font-mono text-fg">systemd</span> service, with its own service account.
  </>,
  "Opens one outbound HTTPS connection to this dashboard and keeps it open. The agent makes its secrets on the server and hands them over once.",
  "Opens nothing on the server: no port, no certificate, no firewall rule, no SSH login.",
];

const NEEDS = ["A Linux server with systemd (amd64 or arm64) and Docker", "Root: the command starts with sudo", "Outbound HTTPS from the server to this dashboard", "No inbound port"];

/** A connected machine: what it is now, and where to go. */
function Connected({ name, serverId, serves }: { name: string; serverId: string; serves: boolean }) {
  const open = `/servers/${encodeURIComponent(serverId)}`;
  return (
    <SuccessCard
      title={`${name} connected`}
      actions={
        <>
          {serves ? (
            <>
              <Button variant="primary" asChild>
                <Link href={newProjectHref({ server: serverId })}>New project on {name}</Link>
              </Button>
              <Button asChild>
                <Link href={open}>Open {name}</Link>
              </Button>
            </>
          ) : (
            <Button variant="primary" asChild>
              <Link href={open}>Open {name}</Link>
            </Button>
          )}
          <Button variant="ghost" asChild>
            <Link href="/servers">All servers</Link>
          </Button>
        </>
      }
    >
      {serves ? "The server is online. Create a project on it, or add services to an existing one." : "The machine is online and does not serve traffic: choose it under Build on in a service's Source page to build on it."}
    </SuccessCard>
  );
}

/**
 * The way to add a server: one command with a one-time code, run on the server. The agent installs itself and connects out,
 * so the dashboard needs no address, certificate or login for it. The card waits for the connection and says when it came.
 * `thisMachine` says the page also offers the button for the machine that runs the dashboard (UseThisMachine), so the card says which of the two is for what.
 */
export function ConnectServer({ thisMachine = false }: { thisMachine?: boolean }) {
  const { code, error, pending, create, progress, expired } = useConnectCode("server");
  const [local, setLocal] = useState(false);
  useEffect(() => {
    let live = true;
    connectAddressAction().then(
      (a) => {
        if (live) setLocal(a.local);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  if (progress?.connected) return <Connected name={progress.name} serverId={progress.serverId} serves={progress.serves} />;
  const waiting = code !== null && !expired;

  return (
    <Card data-testid="connect-server" className="overflow-hidden">
      <div className="border-b px-6 pt-5 pb-4">
        <h2 className="text-base font-semibold">Connect with one command</h2>
        <p className="mt-1 text-[13px] leading-5 text-muted">Run one command on the server. The agent installs itself and connects out to this dashboard.</p>
        <p data-testid="connect-which" className="mt-1 text-[13px] leading-5 text-muted">
          {thisMachine
            ? "Use it for a server other than the machine that runs this dashboard: for that machine, use the button above."
            : "Use it for any server, including the machine that runs this dashboard (there, run it as it is, as root)."}
        </p>
      </div>
      <div className="grid gap-5 px-6 py-6">
        {local && (
          <Callout tone="info" title="This dashboard is reached at a local address">
            The command below carries that address, so it works on the machine that runs this dashboard{thisMachine ? " (the button above does it for you)" : ""}. To connect a different server, first give the dashboard a public https address.{" "}
            {PUBLIC_URL_HOW}
          </Callout>
        )}
        {error && <ActionError error={error} />}
        {waiting ? (
          <div className="grid gap-3">
            <p className="flex items-center gap-2 text-[13px] font-medium">
              <TerminalIcon className="size-4 text-faint" aria-hidden />
              Run this on the server, as a user that can use sudo
            </p>
            <CodeBlock value={code.line} label="the command" title="shell" wrap />
            <div role="status" className="flex items-center gap-3 rounded-xl bg-accent-soft px-4 py-3 text-[13px] text-fg">
              <StatusDot tone="info" live />
              Waiting for the server to connect…
            </div>
            <p className="text-xs text-muted">The code in this command works once and expires in 30 minutes. It is not shown again: make another one if you lose it.</p>
          </div>
        ) : (
          code && expired && (
            <Callout tone="warning" title="The code expired">
              A code works for 30 minutes and once. Make a new one.
            </Callout>
          )
        )}
        <div>
          <Button type="button" onClick={create} loading={pending} variant={waiting ? "secondary" : "primary"}>
            <TerminalIcon />
            {code ? "Make another command" : "Make the command"}
          </Button>
        </div>
      </div>
      <div className="grid gap-6 border-t px-6 py-5 sm:grid-cols-2">
        <section aria-labelledby="connect-does">
          <h3 id="connect-does" className="mb-2.5 text-[13px] font-semibold">
            What the command does
          </h3>
          <Points items={DOES} />
        </section>
        <section aria-labelledby="connect-needs">
          <h3 id="connect-needs" className="mb-2.5 text-[13px] font-semibold">
            What the server needs
          </h3>
          <Points items={NEEDS} />
        </section>
        <p className="text-xs leading-5 text-faint sm:col-span-2">A server connected this way builds on itself, pulls from registries, deploys, runs jobs and databases, and receives images built on other servers.</p>
      </div>
    </Card>
  );
}
