"use client";

import { CircleCheckIcon, GlobeIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { addressProgressAction, changeAddressAction } from "@/app/dashboard-address-actions";
import { ConfirmDialog } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/form";
import { addressView, domainProblem, normalizeDomain, type AddressKind, type AddressPayload, type AddressView } from "@/lib/dashboard-address-core";
import { cn } from "@/lib/utils";

const POLL_MS = 2500;

/** A run being followed: the name asked for and when (the dashboard's clock). */
interface Run {
  to: string;
  requestedAt: number;
}

const KIND_TEXT: Record<AddressKind, string> = {
  generated: "A generated address: it carries this machine's IP address in its name, so it needs no DNS record and gets a real certificate.",
  custom: "Your own domain.",
  local: "This machine only: nothing is served over the internet.",
};

/**
 * The address Keelson is served at, and moving it to a domain of the operator's own: type the name, create its DNS record
 * (the card says which), press the button; the host switches and goes back by itself when the new name does not answer. The old
 * address stops working once the new one does, so the page moves to it by itself when the run is done.
 */
export function AddressPanel({ current, kind, ip, available, resume }: { current: string | null; kind: AddressKind; ip: string | null; available: boolean; resume: (Run & { payload: AddressPayload }) | null }) {
  const [typed, setTyped] = useState("");
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [run, setRun] = useState<Run | null>(resume ? { to: resume.to, requestedAt: resume.requestedAt } : null);
  const [view, setView] = useState<AddressView | null>(null);

  const problem = typed === "" ? undefined : domainProblem(typed);
  const name = normalizeDomain(typed);

  useEffect(() => {
    if (run === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let payload: AddressPayload | null = null;
      try {
        payload = await addressProgressAction();
      } catch {
        // The dashboard restarts during the change, and its old address stops answering: no answer is expected for a while.
      }
      const next = addressView({ requestedAt: run.requestedAt, to: run.to, status: payload?.status ?? null, now: Date.now() });
      if (cancelled) return;
      // When the host says it is done, the old address may already be gone: the new one is where to look.
      const reachable = payload === null ? await reaches(`https://${run.to}`) : false;
      if (cancelled) return;
      if (reachable) {
        window.location.assign(`https://${run.to}/settings/address`);
        return;
      }
      setView(payload === null ? { kind: "running", text: `Moving the dashboard to ${run.to}: it restarts, and its old address stops answering for a moment…`, polling: true } : next);
      if (next.kind === "done" && next.to) {
        window.location.assign(`https://${next.to}/settings/address`);
        return;
      }
      if (payload === null || next.polling) timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [run]);

  function confirm() {
    if (!name) return;
    setError(null);
    start(async () => {
      try {
        const result = await changeAddressAction(name);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setConfirming(false);
        setRun({ to: result.domain, requestedAt: result.requestedAt });
        setView({ kind: "waiting", text: "Waiting for the host to start the change…", polling: true });
      } catch {
        setError("The dashboard did not answer. Check that you are still signed in and try again.");
      }
    });
  }

  const bad = view?.kind === "failed" || view?.kind === "stalled" || view?.kind === "rolled_back";
  const ended = view !== null && !view.polling;

  return (
    <div className="grid gap-6" data-testid="address-panel">
      <Card>
        <CardHeader title="Where this dashboard is" description={current ?? "On this machine only (127.0.0.1)"} />
        <CardBody className="grid gap-3">
          <p className="text-[13px] leading-5 text-muted">{KIND_TEXT[kind]}</p>
          {kind === "generated" && <p className="text-[13px] leading-5 text-muted">Services you create with no domain get an address under it, the same way, with HTTPS and nothing to set up.</p>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Use your own domain" description="Replace this address with a domain you own." />
        {run !== null ? (
          <CardBody className="grid gap-3">
            <div role="status" data-testid="address-progress" data-kind={view?.kind ?? "waiting"} className="grid gap-2">
              <p className={cn("flex items-center gap-2 text-[13px] font-medium", bad ? "text-danger-text" : view?.kind === "done" ? "text-success-text" : "text-fg")}>
                {!ended && <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />}
                {view?.kind === "done" && <CircleCheckIcon className="size-4" aria-hidden />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{view?.text ?? "Waiting for the host to start the change…"}</span>
              </p>
              {ended && (
                <div>
                  <Button type="button" onClick={() => setRun(null)}>
                    Close
                  </Button>
                </div>
              )}
            </div>
          </CardBody>
        ) : available ? (
          <>
            <CardBody className="grid gap-4">
              <Field id="address-domain" label="Domain" hint="For example keelson.example.com." {...(problem ? { error: problem } : {})}>
                <Input id="address-domain" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="keelson.example.com" spellCheck={false} autoComplete="off" autoCapitalize="off" className="font-mono text-[13px]" />
              </Field>
              <div className="grid gap-1.5 text-[13px] leading-5 text-muted">
                <p>
                  First create a DNS record for it: <button type="button" className="underline decoration-dotted underline-offset-2" onClick={() => setShown((v) => !v)}>{shown ? "hide" : "show me"}</button>
                </p>
                {shown && (
                  <p>
                    Type <Code>A</Code>, name <Code>{name ?? "keelson.example.com"}</Code>, value <Code>{ip ?? "the public address of this machine"}</Code>. Ports 80 and 443 of this machine must be open: the certificate is issued over them. It can take a few minutes for the record to spread.
                  </p>
                )}
              </div>
              <Callout tone="warning" title="The old address stops working">
                The browser, every server that connects out and any GitHub webhook use the address you change here. Servers that connect out reconnect by themselves; a GitHub App keeps calling the old address until you press <em>Send them here</em> in Settings, Integrations. If the new name does not answer, the host puts the old one back.
              </Callout>
            </CardBody>
            <CardFooter>
              <Button type="button" variant="primary" disabled={!name || problem !== undefined} onClick={() => setConfirming(true)} data-testid="address-change-button">
                <GlobeIcon />
                Move the dashboard
              </Button>
            </CardFooter>
          </>
        ) : (
          <CardBody>
            <Callout tone="info" title="Not set up on this host">
              Changing the address needs the host helper that the installer sets up, and a dashboard served at a domain. Run the install command again as root on this machine, with <Code>--domain</Code> or without <Code>--private</Code>, then come back.
            </Callout>
          </CardBody>
        )}
      </Card>

      <ConfirmDialog
        open={confirming}
        onOpenChange={(o) => {
          if (pending) return;
          setConfirming(o);
          if (!o) setError(null);
        }}
        title={`Move the dashboard to ${name ?? "this name"}?`}
        description="The dashboard restarts and is unreachable for about a minute while the certificate for the new name is issued. The old address stops working once the new one answers."
        confirmLabel="Move the dashboard"
        pending={pending}
        error={error}
        onConfirm={confirm}
      />
    </div>
  );
}

/** Whether something answers at an origin from here: a request with no CORS, so only the connection is told, not the page. */
async function reaches(origin: string): Promise<boolean> {
  try {
    await fetch(`${origin}/api/health`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(4000) });
    return true;
  } catch {
    return false;
  }
}

