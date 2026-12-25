"use client";

import { useState, useTransition } from "react";
import { revokeAllAccessAction, rotateServerCredentialsAction, type RevokeReport } from "@/app/security-actions";
import { ActionError, ConfirmDialog, useOpAction } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import type { RotationOutcome } from "@/lib/rotation-core";

type Result = RotationOutcome | { state: "running" | "waiting"; message: string };

const BADGES = {
  waiting: { tone: "muted", label: "Waiting" },
  running: { tone: "info", label: "Rotating" },
  rotated: { tone: "success", label: "Rotated" },
  abandoned: { tone: "warning", label: "Not rotated" },
  pending: { tone: "warning", label: "Not finished" },
  refused: { tone: "danger", label: "Not rotated" },
} as const;

/** "Revoke all access", then the servers' credentials, one server after the other with what happened to each. */
export function RevokeSection() {
  const { pending, error, run, clear } = useOpAction();
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<RevokeReport | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [rotationError, setRotationError] = useState<string | null>(null);
  const [rotating, startRotating] = useTransition();

  const rotateAll = (servers: RevokeReport["servers"]) => {
    setRotationError(null);
    setResults(Object.fromEntries(servers.map((s) => [s.id, { state: "waiting", message: "" }])));
    startRotating(async () => {
      for (const server of servers) {
        setResults((all) => ({ ...all, [server.id]: { state: "running", message: "" } }));
        const answer = await rotateServerCredentialsAction(server.id);
        if (!answer.ok) {
          // The unlock ran out: nothing more can be asked until it is given again.
          setRotationError(answer.error);
          setResults((all) => Object.fromEntries(Object.entries(all).filter(([, r]) => r.state !== "running" && r.state !== "waiting")));
          return;
        }
        setResults((all) => ({ ...all, [server.id]: answer.value }));
      }
    });
  };

  return (
    <Card>
      <CardBody className="grid gap-4 pt-5">
        {report === null ? (
          <div>
            <ConfirmDialog
              open={open}
              onOpenChange={(next) => {
                setOpen(next);
                clear();
              }}
              trigger={<Button variant="danger">Revoke all access</Button>}
              title="Revoke all access?"
              description="Every other session is signed out, every API token stops working, and sign-ins under way and unused enrolment codes are dropped. This session stays. You can rotate the servers' credentials next."
              confirmLabel="Revoke all access"
              destructive
              typeToConfirm="revoke"
              pending={pending}
              error={error}
              onConfirm={() =>
                run(
                  () => revokeAllAccessAction("revoke"),
                  (value) => {
                    setReport(value);
                    setOpen(false);
                  },
                )
              }
            />
          </div>
        ) : (
          <>
            <ul className="grid gap-1 text-[13px] text-fg">
              {report.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="text-[13px] leading-5 text-muted">
              Passwords and second factors stay: check the passkeys and recovery codes above, and change the password if it may be known.
            </p>
            {report.servers.length > 0 && (
              <div className="grid gap-3 border-t pt-4">
                <p className="text-[13px] leading-5 text-muted">
                  Rotate each server&apos;s credentials. A server that does not answer keeps its old ones: rotate it from its settings once it is back. Anything else that calls a server directly, such as a CI job, needs the new values.
                </p>
                <ul className="divide-y">
                  {report.servers.map((server) => {
                    const result = results[server.id];
                    return (
                      <li key={server.id} className="grid gap-1 py-2.5">
                        <div className="flex items-center justify-between gap-4">
                          <span className="min-w-0 truncate text-[13px] font-medium text-fg">{server.name}</span>
                          {result && <StatusBadge view={BADGES[result.state]} />}
                        </div>
                        {result && result.state !== "rotated" && result.message !== "" && <p className="text-[13px] leading-5 text-muted">{result.message}</p>}
                      </li>
                    );
                  })}
                </ul>
                <ActionError error={rotationError} />
                <div>
                  <Button variant="primary" loading={rotating} onClick={() => rotateAll(report.servers.filter((s) => results[s.id]?.state !== "rotated"))}>
                    {Object.keys(results).length === 0 ? "Rotate all servers" : "Rotate the rest"}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
