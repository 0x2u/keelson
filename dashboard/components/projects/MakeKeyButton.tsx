"use client";

import { KeyRoundIcon } from "lucide-react";
import { useState } from "react";
import { downloadText } from "@/components/security/RecoveryCodesDialog";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { KEY_FILE, keyFile, makeAgeKey } from "@/lib/age-key-core";

/** Makes the key of the backups in the browser: the secret half goes to the downloads, `onMade` receives the public one. */
export function MakeKeyButton({ onMade }: { onMade: (recipient: string) => void }) {
  const [state, setState] = useState<"none" | "made" | "failed">("none");
  const make = async () => {
    try {
      const key = await makeAgeKey();
      downloadText(KEY_FILE, keyFile(key, new Date()));
      onMade(key.recipient);
      setState("made");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="grid gap-3">
      {state === "made" && (
        <Callout tone="warning" title={`Keep ${KEY_FILE} safe`}>
          It is in your downloads, and nowhere else: neither the server nor this dashboard has it. Without it, no backup can be read. Put it in a password manager.
        </Callout>
      )}
      {state === "failed" && <Callout tone="warning">This browser makes no key here: it needs a recent one, and a dashboard served over HTTPS. Use age-keygen on your own computer.</Callout>}
      {state !== "made" && (
        <Button type="button" size="sm" className="justify-self-start" onClick={() => void make()}>
          <KeyRoundIcon />
          Make a key
        </Button>
      )}
    </div>
  );
}
