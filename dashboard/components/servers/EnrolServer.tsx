"use client";

import { useEffect, useState, useTransition } from "react";
import { enrolServerAction } from "@/app/server-enrol-actions";
import { ActionError } from "@/components/kit/actions";
import { InstallSuccess, WizardCard } from "@/components/servers/install";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code";
import { TextAreaField, TextField } from "@/components/ui/form";
import { ENROL_COMMAND, parseEnrolment } from "@/lib/enroll-core";
import type { EnrolResult } from "@/lib/enroll";

/** The host the string names, to suggest a name; null while the string is not (yet) valid. */
function hostOf(text: string): string | null {
  try {
    return parseEnrolment(text).host;
  } catch {
    return null;
  }
}

/**
 * Adds a server from the string `keelson-agent enroll-code` prints. A string that arrives in the link only fills the field:
 * nothing is sent until the operator presses Enrol.
 */
export function EnrolServer({ initial = "" }: { initial?: string }) {
  const [text, setText] = useState(initial);
  const [name, setName] = useState("");
  const [result, setResult] = useState<EnrolResult | null>(null);
  const [pending, start] = useTransition();
  const host = hostOf(text);

  // The code does not stay in the address bar, the history, a Referer or the path a server action posts to.
  useEffect(() => {
    if (initial !== "") window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [initial]);

  function enrol() {
    setResult(null);
    start(async () => {
      try {
        const r = await enrolServerAction(text, name);
        setResult(r);
        if (r.ok) setText("");
      } catch {
        setResult({ ok: false, message: "The request failed. Check that you are still signed in and try again." });
      }
    });
  }

  if (result?.ok) return <InstallSuccess serverId={result.serverId} notes={result.deployable ? [] : ["This agent has no deploy secret: the server is read-only until you set one."]} />;
  const failed = result && !result.ok ? result : null;

  return (
    <WizardCard
      title="Enrol with a code"
      description="On the server, as root, run the command below. It prints one line, valid for 15 minutes and for one use. Paste it here: the dashboard checks the agent's certificate against the line, then collects the credentials itself."
      footer={
        <Button type="button" variant="primary" onClick={enrol} loading={pending} disabled={text.trim() === ""}>
          Enrol
        </Button>
      }
    >
      <CodeBlock value={ENROL_COMMAND} label="the command" />
      <TextAreaField
        id="enrol-string"
        label="Enrolment string"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        spellCheck={false}
        autoComplete="off"
        mono
        placeholder="kse1.…"
        hint={`${initial !== "" && text === initial ? "Filled from the link: check it, then press Enrol. " : ""}The line holds a one-time code and is not saved.`}
        error={failed?.field === "string" ? failed.message : undefined}
      />
      <TextField id="enrol-name" label="Name" optional value={name} onChange={(e) => setName(e.target.value)} placeholder={host ?? "Defaults to the server's address"} error={failed?.field === "name" ? failed.message : undefined} />
      {failed && failed.field === undefined && <ActionError error={failed.message} />}
    </WizardCard>
  );
}
