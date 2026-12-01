"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ActionOutcome } from "@/lib/ops/outcome";

/**
 * Runs a server action that answers an ActionOutcome: `pending` while it runs, `error` (a sentence) when it was refused, the
 * page re-rendered when it worked. `onOk` gets the value, to toast or to navigate.
 */
export function useOpAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<Extract<ActionOutcome<unknown>, { ok: false }> | null>(null);

  function run<T>(call: () => Promise<ActionOutcome<T>>, onOk?: (value: T) => void): void {
    setError(null);
    setFailure(null);
    start(async () => {
      const result = await call();
      if (!result.ok) {
        setError(result.error);
        setFailure(result);
        return;
      }
      onOk?.(result.value);
      router.refresh();
    });
  }

  return { pending, error, failure, run, clear: () => { setError(null); setFailure(null); } };
}
