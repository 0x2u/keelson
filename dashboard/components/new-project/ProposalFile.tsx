"use client";

import { CircleDotIcon, RotateCcwIcon, SparklesIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { createProjectAction } from "@/app/new-project-actions";
import { validateProjectConfigAction } from "@/app/project-config-actions";
import { CheckPanel, useLiveCheck } from "@/components/config/ConfigEditor";
import { YamlEditor, type YamlEditorHandle } from "@/components/config/YamlEditor";
import { ActionError, useOpAction } from "@/components/kit/actions";
import { ProjectIssues } from "@/components/projects/ProjectIssues";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { projectHref } from "@/lib/nav-core";
import { madeNotice } from "@/lib/made-secrets-core";
import type { Blocker } from "@/lib/new-project-wizard-core";
import { refusal as refused } from "@/lib/ops/outcome";
import { countIssues, markedIssues } from "@/lib/project-config-core";

/**
 * The project file the wizard settled on: shown as text, edited freely, checked by the agent while it rests (the verdict a
 * creation would get, each problem marked at its line), and written with one click. Nothing is written before that click.
 * `side` goes above the verdict at the right (the project's name and server).
 */
export function ProposalFile({
  name,
  server,
  content,
  onChange,
  proposed,
  onRegenerate,
  blockers,
  warnings,
  side,
}: {
  name: string;
  server: string | null;
  content: string;
  onChange: (text: string) => void;
  /** The file is a proposal that the operator has changed by hand: offer to take the proposal back. Absent for an imported file. */
  proposed?: { edited: boolean };
  onRegenerate?: () => void;
  blockers: Blocker[];
  /** Said before creating, not blocking: a service nobody can reach. */
  warnings: string[];
  side?: ReactNode;
}) {
  const router = useRouter();
  const editor = useRef<YamlEditorHandle>(null);
  const create = useOpAction();
  const { current, failure } = useLiveCheck(
    content,
    { text: "", issues: [] },
    // Without a server there is nobody to ask: the verdict says so instead of guessing.
    async (text) => (server === null ? refused("Choose a server to have the file checked.", "invalid") : validateProjectConfigAction(server, name === "" ? "new-project" : name, text)),
  );
  const issues = current?.issues ?? [];
  const blocked = countIssues(issues).errors > 0 || blockers.length > 0 || current === null || failure !== undefined;
  const jump = (line: number) => editor.current?.scrollToLine(line);

  function submit() {
    if (server === null || blocked) return;
    create.run(
      () => createProjectAction(server, name, content),
      ({ made }) => {
        toast.success(`Created ${name}`, made.length > 0 ? { description: madeNotice(made) } : undefined);
        router.push(projectHref(name));
      },
    );
  }

  const fail = create.failure;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start">
      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="font-mono text-[13px] font-semibold text-fg">{name === "" ? "project" : name}.yaml</h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
              <SparklesIcon aria-hidden className="size-3.5 text-accent-text" />
              {proposed ? (proposed.edited ? "Edited by hand: the form no longer changes it." : "Proposed from your answers. Edit the text freely.") : "Paste the file, or write it."}
            </p>
          </div>
          {proposed?.edited && onRegenerate && (
            <Button size="sm" variant="ghost" onClick={onRegenerate} disabled={create.pending}>
              <RotateCcwIcon /> Take the proposal back
            </Button>
          )}
        </div>
        <YamlEditor
          ref={editor}
          value={content}
          onChange={onChange}
          issues={markedIssues(issues)}
          readOnly={create.pending}
          label="Project file"
          className="h-[min(72vh,44rem)] min-h-96 rounded-none shadow-none focus-within:shadow-[inset_0_0_0_1px_var(--accent)]"
        />
        <p className="border-t px-4 py-2 text-xs text-muted">Nothing is written on the server before you press Create.</p>
      </Card>

      <div className="grid min-w-0 gap-4 xl:sticky xl:top-20">
        {side}
        <CheckPanel
          current={current}
          failure={failure}
          dirty
          idle={content.trim() === "" ? "Nothing to check yet: paste or write the file." : undefined}
          about="The file as the agent reads it. Create gets the same verdict."
          onSelectLine={jump}
        />
        <Card>
          <CardHeader title="Create" titleAs="h3" description="The file is written on the server and its services are deployed for the first time." />
          <CardBody className="grid gap-3">
            {blockers.length > 0 && (
              <ul className="grid gap-1.5 text-[13px] text-muted" aria-label="What stops the creation">
                {blockers.map((b) => (
                  <li key={`${b.field}-${b.message}`} className="flex items-start gap-2">
                    <CircleDotIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint" />
                    <span>{b.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {warnings.length > 0 && (
              <Callout tone="warning" title="Reachable by nobody">
                <span className="font-mono text-fg">{warnings.join(", ")}</span> answer{warnings.length === 1 ? "s" : ""} HTTP but {warnings.length === 1 ? "has" : "have"} no host, so no route: give it a host in the earlier step, or add a route in the file.
              </Callout>
            )}
            {fail && (
              <div className="grid gap-2">
                <ActionError error={`The project was not created: ${fail.error}`} />
                {fail.issues.length > 0 && <ProjectIssues issues={fail.issues} onSelectLine={jump} />}
              </div>
            )}
            <Button variant="primary" size="lg" className="w-full" onClick={submit} disabled={blocked} loading={create.pending}>
              {create.pending ? "Creating…" : `Create ${name === "" ? "the project" : name}`}
            </Button>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
