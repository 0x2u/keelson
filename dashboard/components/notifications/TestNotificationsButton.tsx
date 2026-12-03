"use client";

import { CircleCheckIcon, CircleXIcon, SendIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { testNotificationsAction } from "@/app/notifications-actions";
import { DisabledWithReason, toastActionError } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import type { TestResult } from "@/contract/types";
import { describeChannelResult, testSummary } from "@/lib/notifications-core";

/** What a test of the channels answered: the sentence, then one line per channel. */
export function TestResults({ result, onDismiss }: { result: TestResult; onDismiss?: () => void }) {
  const summary = testSummary(result);
  return (
    <div role="status" data-slot="notification-test-results">
      <Callout
        tone={summary.tone}
        title={summary.text}
        actions={
          onDismiss && (
            <Button type="button" size="xs" variant="ghost" onClick={onDismiss}>
              Dismiss
            </Button>
          )
        }
      >
        {result.channels.length > 0 && (
          <ul className="mt-1.5 grid gap-1">
            {result.channels.map((c) => (
              <li key={c.channel} data-ok={c.ok} className={c.ok ? "flex items-center gap-2 text-success-text" : "flex items-center gap-2 text-danger-text"}>
                {c.ok ? <CircleCheckIcon aria-hidden className="size-3.5 shrink-0" /> : <CircleXIcon aria-hidden className="size-3.5 shrink-0" />}
                <span className="font-mono text-xs">{describeChannelResult(c)}</span>
              </li>
            ))}
          </ul>
        )}
      </Callout>
    </div>
  );
}

/**
 * Sends a test message on every channel of the server; `onResult` gets, channel by channel, whether it arrived. Disabled with
 * its reason when the server cannot be written to or has no channel.
 */
export function TestNotificationsButton({ serverId, disabledReason, onResult }: { serverId: string; disabledReason?: string | null; onResult: (result: TestResult) => void }) {
  const [pending, setPending] = useState(false);

  async function send() {
    setPending(true);
    try {
      const r = await testNotificationsAction({ serverId });
      if (!r.ok) {
        toastActionError("The test was not sent", r.error);
        return;
      }
      onResult(r.value);
    } catch {
      toast.error("The request failed before the dashboard answered.");
    } finally {
      setPending(false);
    }
  }

  const button = (
    <Button type="button" size="sm" loading={pending} disabled={Boolean(disabledReason)} onClick={() => void send()}>
      <SendIcon aria-hidden />
      Send a test
    </Button>
  );
  return disabledReason ? <DisabledWithReason reason={disabledReason}>{button}</DisabledWithReason> : button;
}
