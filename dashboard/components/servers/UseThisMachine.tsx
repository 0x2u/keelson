"use client";

import { CircleCheckIcon, HouseIcon, LoaderCircleIcon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { connectThisMachineAction } from "@/app/connect-machine-actions";
import { ActionError } from "@/components/kit/actions";
import { useConnectMachineRun } from "@/components/servers/useConnectMachineRun";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import type { ConnectRun } from "@/lib/connect-machine-core";
import { newProjectHref, serverHref } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

/** What the button does, in two sentences: said on the card, before the click. */
const WHAT_IT_DOES = "This installs the Keelson agent on the machine that runs this dashboard, as a service, and connects it here: nothing is opened to the internet. Docker must be installed on this machine.";

/**
 * "Use this machine as a server": the machine that runs the dashboard becomes its first server in one click. The host does the
 * work (lib/connect-machine-core.ts); this card asks, then follows the run: waiting for the host, installing, waiting for the
 * agent to connect, and the server it became. `resume` is a run already going when the page opened (a reload, a second tab).
 *
 * `onlyFirst` is for the Overview: once a server exists the card is not offered again, but a run that was started from the card
 * stays on screen until it is dismissed (the page refreshes by itself and would otherwise take the result away).
 */
export function UseThisMachine({ resume, hasServer = false, onlyFirst = false }: { resume: ConnectRun | null; hasServer?: boolean; onlyFirst?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { run, view, begin, clear } = useConnectMachineRun(resume);

  function request() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await connectThisMachineAction();
        if (result.ok) begin({ requestedAt: result.requestedAt });
        else setError(result.error);
      } catch {
        setError("The dashboard did not answer. Check that you are still signed in and try again.");
      }
    });
  }

  if (onlyFirst && hasServer && run === null) return null;

  const kind = view?.kind ?? "waiting";
  const ended = view !== null && !view.polling;
  const bad = kind === "failed" || kind === "stalled";

  let footer: ReactNode = null;
  if (run === null) {
    footer = (
      <Button type="button" variant="primary" onClick={request} loading={pending} data-testid="use-this-machine-button">
        <HouseIcon />
        Use this machine
      </Button>
    );
  } else if (kind === "done" && view?.server) {
    footer = (
      <>
        {view.server.serves && (
          <Button variant="primary" asChild>
            <Link href={newProjectHref({ server: view.server.id })}>New project on {view.server.name}</Link>
          </Button>
        )}
        <Button variant={view.server.serves ? "secondary" : "primary"} asChild>
          <Link href={serverHref(view.server.id)}>Open {view.server.name}</Link>
        </Button>
      </>
    );
  } else if (ended) {
    footer = (
      <Button type="button" onClick={clear}>
        Try again
      </Button>
    );
  }

  return (
    <Card data-testid="use-this-machine" className="overflow-hidden">
      <CardHeader title="Use this machine as a server" description={WHAT_IT_DOES} className="pt-5" />
      {run !== null ? (
        <CardBody className="grid gap-3">
          <div className="grid gap-2" role="status" data-testid="use-this-machine-progress" data-kind={kind}>
            <p className={cn("flex items-center gap-2 text-[13px] font-medium", bad ? "text-danger-text" : kind === "done" ? "text-success-text" : "text-fg")}>
              {!ended && <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />}
              {kind === "done" && <CircleCheckIcon className="size-4" aria-hidden />}
              <span className="min-w-0 [overflow-wrap:anywhere]">{view?.text ?? "Waiting for the host to start…"}</span>
            </p>
            {view?.detail && <p className="text-xs leading-5 text-muted [overflow-wrap:anywhere]">{view.detail}</p>}
            {kind === "done" && view?.server && (
              <p className="text-xs leading-5 text-muted">
                {view.server.serves ? "The server is online. Create a project on it, or add services to an existing one." : "The machine is online and does not serve traffic."}
              </p>
            )}
          </div>
        </CardBody>
      ) : (
        error && (
          <CardBody>
            <ActionError error={error} />
          </CardBody>
        )
      )}
      {footer !== null && <CardFooter className="justify-start">{footer}</CardFooter>}
    </Card>
  );
}
