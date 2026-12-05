"use client";

import { GlobeIcon, PlayIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { enableProxyAction } from "@/app/proxy-actions";
import { ConfirmDialog, GatedButton } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { CARD_TITLE, PROGRESS_TEXT, REPAIR_BUTTON, confirmText, nextSteps, summary, whatHappens, type ProxyTab, type Summary } from "@/lib/proxy-enable-core";

/** What stays on the page once the proxy is on: what happened and what to do next, until the operator closes it. */
interface Done {
  summary: Summary;
  steps: string[];
}

/**
 * The Proxy tab's way in for a server that has no proxy yet: a card that says what Enable the proxy does, in plain words, and
 * the button (confirmed, unlocked when step-up is on, with the agent's own sentence when it fails). A proxy whose Caddy container
 * does not run gets the same request as "Start Caddy again", above what the tab shows. Once the proxy is on, the page shows what
 * is there (`children`) with what to do next above it: this component stays mounted across the refresh, so that message does not
 * vanish with the card.
 */
export function EnableProxy({ serverId, serverName, canDeploy, tab, children }: { serverId: string; serverName: string; canDeploy: boolean; tab: ProxyTab; children?: ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [pending, startTransition] = useTransition();

  function request() {
    setError(null);
    startTransition(async () => {
      try {
        const answer = await enableProxyAction(serverId);
        if (answer.ok) {
          setOpen(false);
          setDone({ summary: summary(answer.result), steps: nextSteps(answer.dnsTarget) });
          router.refresh();
        } else {
          setError(answer.error);
        }
      } catch {
        setError("The dashboard did not answer.");
      }
    });
  }

  const dialog = (trigger: ReactNode, title: string, description: string, confirmLabel: string) => (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) setError(null);
        setOpen(next);
      }}
      trigger={trigger}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      pending={pending}
      error={error}
      onConfirm={request}
    >
      {pending && (
        <p role="status" data-testid="enable-proxy-progress" className="text-[13px] leading-5 text-muted">
          {PROGRESS_TEXT}
        </p>
      )}
    </ConfirmDialog>
  );

  if (done !== null) {
    return (
      <div className="space-y-6">
        <Callout
          tone="success"
          role="status"
          title={done.summary.title}
          actions={
            <Button type="button" size="sm" onClick={() => setDone(null)}>
              Close
            </Button>
          }
        >
          <div data-testid="enable-proxy-done" className="space-y-2">
            <p>{done.summary.detail}</p>
            <p className="font-medium text-fg">Next:</p>
            <ol className="list-decimal space-y-1 pl-5">
              {done.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p>
              <Link href="/projects">Open the projects</Link>
            </p>
          </div>
        </Callout>
        {children}
      </div>
    );
  }

  if (tab.kind === "enable") {
    return (
      <Card data-testid="enable-proxy-card">
        <CardHeader title={CARD_TITLE} description={`${serverName} serves nothing on a domain yet.`} className="pt-5" />
        <CardBody>
          <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-5 text-muted">
            {whatHappens(tab).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </CardBody>
        <CardFooter>
          {dialog(
            <GatedButton type="button" variant="primary" canDeploy={canDeploy} data-testid="enable-proxy-button">
              <GlobeIcon />
              Enable the proxy
            </GatedButton>,
            `Enable the proxy on ${serverName}?`,
            confirmText(tab, serverName),
            "Enable the proxy",
          )}
        </CardFooter>
      </Card>
    );
  }

  if (tab.kind === "repair") {
    return (
      <div className="space-y-6">
        <Callout
          tone="warning"
          title={`Caddy is not answering (${tab.container} is ${tab.state})`}
          actions={dialog(
            <GatedButton type="button" size="sm" canDeploy={canDeploy} data-testid="enable-proxy-button">
              <PlayIcon />
              {REPAIR_BUTTON}
            </GatedButton>,
            `Start Caddy again on ${serverName}?`,
            `Keelson starts the container ${tab.container} again. Nothing else changes: the proxy loads its routes by itself within seconds.`,
            REPAIR_BUTTON,
          )}
        >
          The proxy is on, but its Caddy does not run, so nothing is served on a domain.
        </Callout>
        {children}
      </div>
    );
  }

  return <>{children}</>;
}
