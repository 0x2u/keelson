"use client";

import { useState } from "react";
import { toast } from "sonner";
import { testNotificationsAction } from "@/app/notifications-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toastActionError } from "@/components/unlock";
import type { TestResult } from "@/contract/types";
import { describeChannelResult, testSummary } from "@/lib/notifications-core";

/** What a test of the channels answered: the sentence, then one line per channel. */
export function TestResults({ result }: { result: TestResult }) {
  const summary = testSummary(result);
  return (
    <div role="status" className="space-y-2 text-sm" data-slot="notification-test-results">
      <Badge variant={summary.tone}>{summary.text}</Badge>
      {result.channels.length > 0 && (
        <ul className="space-y-1">
          {result.channels.map((c) => (
            <li key={c.channel} data-ok={c.ok} className={c.ok ? "text-success-text" : "text-destructive-text"}>
              {describeChannelResult(c)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Sends a test message on every channel of the server and shows, channel by channel, whether it arrived. */
export function TestNotificationsButton({ serverId, disabled }: { serverId: string; disabled?: boolean }) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  async function send() {
    setPending(true);
    try {
      const r = await testNotificationsAction({ serverId });
      if (!r.ok) {
        toastActionError("The test was not sent", r.error);
        return;
      }
      setResult(r.value);
    } catch {
      toast.error("The request failed before the dashboard answered.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" size="sm" loading={pending} disabled={disabled} onClick={() => void send()}>
        Send a test
      </Button>
      {result !== null && <TestResults result={result} />}
    </div>
  );
}
