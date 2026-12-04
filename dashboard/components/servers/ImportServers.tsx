"use client";

import { CircleAlertIcon, CircleCheckIcon, CircleMinusIcon, FileUpIcon, TerminalIcon } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { importServersAction, type ImportOutcome, type ImportStatus } from "@/app/server-import-actions";
import { ActionError } from "@/components/kit/actions";
import { WizardCard } from "@/components/servers/install";
import { Button } from "@/components/ui/button";
import { CheckboxField, TextAreaField } from "@/components/ui/form";
import { cn } from "@/lib/utils";

const EXAMPLE = `{
  "servers": [
    { "name": "local", "url": "http://127.0.0.1:7070", "token": "…at least 32 characters…" },
    { "name": "vps", "ssh": { "host": "203.0.113.7", "port": 22, "user": "debian" } }
  ]
}`;

const MARK: Record<ImportStatus, { icon: typeof CircleCheckIcon; tone: string; label: string }> = {
  added: { icon: CircleCheckIcon, tone: "text-success-text", label: "Added" },
  added_unreachable: { icon: CircleAlertIcon, tone: "text-warning-text", label: "Added, not answering" },
  exists: { icon: CircleMinusIcon, tone: "text-faint", label: "Already there" },
  invalid: { icon: CircleAlertIcon, tone: "text-danger-text", label: "Refused" },
  unreachable: { icon: CircleAlertIcon, tone: "text-danger-text", label: "Not added" },
  install: { icon: TerminalIcon, tone: "text-info-text", label: "Needs an agent" },
};

/** Registers several servers from a JSON file (lib/server-import-core.ts has the format). */
export function ImportServers() {
  const [text, setText] = useState("");
  const [keep, setKeep] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  async function load(file: File | undefined) {
    if (!file) return;
    setOutcome(null);
    setProblem(null);
    setText(await file.text());
  }

  function submit() {
    setOutcome(null);
    setProblem(null);
    start(async () => {
      try {
        setOutcome(await importServersAction(text, keep));
      } catch {
        setProblem("The import failed. Check that you are still signed in and try again.");
      }
    });
  }

  return (
    <WizardCard
      title="Import servers from a file"
      description="A JSON list of servers. An agent that already runs is checked and registered; an address without an agent is sent to the installer. A name that exists is never overwritten. The file holds tokens: keep it out of version control."
      footer={
        <Button type="button" variant="primary" onClick={submit} loading={pending} disabled={text.trim() === ""}>
          Import
        </Button>
      }
    >
      <TextAreaField
        id="import-text"
        label="File content"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={10}
        spellCheck={false}
        mono
        placeholder={EXAMPLE}
        hint={
          <>
            Per server: <code className="font-mono">name</code>, <code className="font-mono">url</code>, <code className="font-mono">token</code>, and optionally <code className="font-mono">deploy_secret</code>, <code className="font-mono">ca_cert</code>, <code className="font-mono">client_cert</code>, <code className="font-mono">client_key</code>; or <code className="font-mono">name</code> with <code className="font-mono">ssh: {"{ host, port, user }"}</code>.
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <input ref={input} type="file" accept=".json,application/json" className="sr-only" tabIndex={-1} onChange={(e) => void load(e.target.files?.[0])} />
        <Button type="button" size="sm" onClick={() => input.current?.click()}>
          <FileUpIcon /> Choose a file…
        </Button>
        <CheckboxField id="import-keep" label="Keep agents that do not answer yet" checked={keep} onCheckedChange={(v) => setKeep(v === true)} />
      </div>
      {problem && <ActionError error={problem} />}
      {outcome && !outcome.ok && <ActionError error={outcome.error} />}
      {outcome?.ok && (
        <ul className="divide-y overflow-hidden rounded-xl shadow-[inset_0_0_0_1px_var(--line-strong)]" aria-label="Import result">
          {outcome.rows.map((r, i) => {
            const m = MARK[r.status];
            return (
              <li key={`${r.name}-${i}`} className="flex items-start gap-3 px-4 py-3 text-[13px]">
                <m.icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", m.tone)} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {r.name} <span className="font-normal text-muted">· {m.label}</span>
                  </p>
                  {r.message && <p className="text-muted">{r.message}</p>}
                  {r.status === "unreachable" && <p className="text-muted">Start the agent and import again, or tick “Keep agents that do not answer yet” to register it anyway.</p>}
                </div>
                {r.installHref && (
                  <Button asChild size="xs">
                    <Link href={r.installHref}>Install</Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </WizardCard>
  );
}
