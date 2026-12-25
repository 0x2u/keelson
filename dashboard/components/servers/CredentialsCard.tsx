"use client";

import { useState } from "react";
import { toast } from "sonner";
import { finishRotationAction, rotateServerCredentialsAction } from "@/app/security-actions";
import { ActionError, ConfirmDialog, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Fact, Facts } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { RelativeTime } from "@/components/ui/time";
import type { RotationOutcome } from "@/lib/rotation-core";

export interface CredentialsCardProps {
  serverId: string;
  name: string;
  /** Whether the dashboard reaches this server itself, so that other tools may too. */
  direct: boolean;
  /** Why rotating is not offered here, or null. */
  unavailable: string | null;
  /** A rotation this dashboard started and could not finish yet. */
  unfinished: boolean;
  /** When the agent last took new credentials: null = never, absent = it cannot say. */
  rotatedAt?: string | null;
  /** When each certificate ends (RFC 3339); the ones a server does not have, or cannot tell, are left out. */
  certificates: { label: string; expires: string }[];
}

/** What the dashboard and this server authenticate with: when it changed, when the certificates end, and rotating it. */
export function CredentialsCard({ serverId, name, direct, unavailable, unfinished, rotatedAt, certificates }: CredentialsCardProps) {
  const { pending, error, run, clear } = useOpAction();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const attempt = (action: typeof rotateServerCredentialsAction) => {
    setProblem(null);
    run(
      () => action(serverId),
      (outcome: RotationOutcome) => {
        setOpen(false);
        if (outcome.state === "rotated") toast.success(outcome.message);
        else setProblem(outcome.message);
      },
    );
  };

  return (
    <Card>
      <CardHeader title="Credentials" description="The read token, deploy secret and certificates this dashboard and the server know each other by." />
      <CardBody className="grid gap-4">
        <Facts columns={2}>
          {rotatedAt !== undefined && <Fact label="Last rotated">{rotatedAt === null ? "Never" : <RelativeTime at={rotatedAt} />}</Fact>}
          {certificates.map((c) => (
            <Fact key={c.label} label={c.label}>
              Ends <RelativeTime at={c.expires} future />
            </Fact>
          ))}
        </Facts>
        {unfinished && (
          <Callout tone="warning" title="A rotation is not finished">
            The old and the new credentials are both kept until the server confirms. It is retried every few minutes.
            <div className="mt-2">
              <Button variant="secondary" loading={pending && !open} onClick={() => attempt(finishRotationAction)}>
                Finish rotation
              </Button>
            </div>
          </Callout>
        )}
        {unavailable !== null ? (
          <p className="text-[13px] leading-5 text-muted">{unavailable}</p>
        ) : (
          <div>
            <ConfirmDialog
              open={open}
              onOpenChange={(next) => {
                setOpen(next);
                clear();
              }}
              trigger={<Button variant="secondary">Rotate credentials</Button>}
              title={`Rotate the credentials of ${name}?`}
              description="The dashboard gets new ones and proves they work before the old ones stop. Deployments go on; open log streams end."
              confirmLabel="Rotate"
              pending={pending}
              error={error}
              onConfirm={() => attempt(rotateServerCredentialsAction)}
            >
              {direct && (
                <p className="text-[13px] leading-5 text-muted">
                  Anything else that calls this server itself, such as a CI job, the GitHub Action or a second dashboard, stops working until you give it the new token and deploy secret from <span className="font-mono text-fg">/etc/keelson</span> on the server, and a new client certificate.
                </p>
              )}
            </ConfirmDialog>
          </div>
        )}
        <ActionError error={problem ?? (open ? null : error)} />
      </CardBody>
    </Card>
  );
}
