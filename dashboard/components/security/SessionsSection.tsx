"use client";

import { LogOutIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { revokeOtherSessionsAction, revokeSessionAction } from "@/app/auth-actions";
import { ConfirmDialog } from "@/components/kit/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Tooltip } from "@/components/ui/overlay";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { toastCopy } from "@/lib/toast-core";
import { parseUserAgent } from "@/lib/user-agent";

export interface SessionView {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  ip: string | null;
  userAgent: string | null;
  method: string;
}

const METHOD: Record<string, string> = {
  password: "Password",
  "password+totp": "Password + authenticator",
  "password+recovery": "Password + recovery code",
  passkey: "Passkey",
  sso: "Single sign-on",
};

const NO_IP = "Not available: the dashboard is not behind a trusted proxy, so it cannot tell clients apart.";

export function SessionsSection({ sessions, currentId }: { sessions: SessionView[]; currentId: string | null }) {
  const [target, setTarget] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [othersOpen, setOthersOpen] = useState(false);
  const [othersError, setOthersError] = useState<string | null>(null);
  const [revoking, startRevoke] = useTransition();
  const [revokingOthers, startRevokeOthers] = useTransition();
  const others = sessions.filter((s) => s.id !== currentId).length;

  function signOut(id: string) {
    setError(null);
    startRevoke(async () => {
      try {
        await revokeSessionAction(id);
        setTarget(null);
        toast.success(toastCopy.done("revoked", "session"));
      } catch {
        setError("Reload the page and try again.");
      }
    });
  }

  function signOutOthers() {
    setOthersError(null);
    startRevokeOthers(async () => {
      try {
        await revokeOtherSessionsAction();
        setOthersOpen(false);
        toast.success("Signed out of all other sessions");
      } catch {
        setOthersError("Could not sign out the other sessions. Reload the page and try again.");
      }
    });
  }

  return (
    <Card>
      <CardHeader
        title="Active sessions"
        description="Browsers signed in to this dashboard now. Sign out any you do not recognise."
        actions={
          <ConfirmDialog
            open={othersOpen}
            onOpenChange={(next) => {
              setOthersOpen(next);
              if (next) setOthersError(null);
            }}
            trigger={
              <Button variant="danger-ghost" size="sm" disabled={others === 0}>
                <LogOutIcon />
                <span className="hidden sm:inline">Sign out all other sessions</span>
                <span className="sm:hidden">Sign out others</span>
              </Button>
            }
            title="Sign out all other sessions?"
            description={`${others === 1 ? "1 other session" : `${others} other sessions`} will end immediately and need the password (and second factor) to sign in again. This session stays signed in.`}
            confirmLabel="Sign out other sessions"
            destructive
            pending={revokingOthers}
            error={othersError}
            onConfirm={signOutOthers}
          />
        }
      />
      <div className="border-t">
        <Table>
          <THead>
            <TR>
              <TH>Device</TH>
              <TH>IP address</TH>
              <TH>Signed in with</TH>
              <TH>Started</TH>
              <TH>Last active</TH>
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {sessions.map((s) => {
              const current = s.id === currentId;
              const device = parseUserAgent(s.userAgent);
              return (
                <TR key={s.id} data-session={s.id} data-current={current || undefined} className={current ? "bg-accent-soft/40 hover:bg-accent-soft/50" : undefined}>
                  <TD>
                    <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                      <span className="font-medium text-fg" title={s.userAgent ?? undefined}>
                        {device}
                      </span>
                      {current && <Badge tone="accent">This session</Badge>}
                    </div>
                  </TD>
                  <TD className="font-mono text-xs whitespace-nowrap text-muted">
                    {s.ip === "local" ? (
                      <Tooltip content={NO_IP}>
                        <span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-4">
                          Not available
                        </span>
                      </Tooltip>
                    ) : (
                      (s.ip ?? "Unknown")
                    )}
                  </TD>
                  <TD className="whitespace-nowrap">{METHOD[s.method] ?? s.method}</TD>
                  <TD className="whitespace-nowrap text-muted">
                    <RelativeTime at={s.createdAt} />
                  </TD>
                  <TD className="whitespace-nowrap text-muted">
                    <RelativeTime at={s.lastSeenAt} />
                  </TD>
                  <TD className="text-right">
                    {!current && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setError(null);
                          setTarget(s);
                        }}
                        aria-label={`Sign out session ${device}`}
                      >
                        <LogOutIcon /> Sign out
                      </Button>
                    )}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </div>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(next) => {
          if (!next) setTarget(null);
        }}
        title="Sign out this session?"
        description="It ends immediately and needs the password (and second factor) to sign in again."
        confirmLabel="Sign out"
        destructive
        typeToConfirm={target ? parseUserAgent(target.userAgent) : undefined}
        pending={revoking}
        error={error}
        onConfirm={() => target && signOut(target.id)}
      />
    </Card>
  );
}
