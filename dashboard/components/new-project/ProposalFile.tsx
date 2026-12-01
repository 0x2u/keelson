"use client";

import { RotateCcwIcon, SparklesIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef } from "react";
import { toast } from "sonner";
import { createProjectAction } from "@/app/new-project-actions";
import { validateProjectConfigAction } from "@/app/project-config-actions";
import { Verdict, useLiveCheck } from "@/components/config/ConfigEditor";
import { YamlEditor, type YamlEditorHandle } from "@/components/config/YamlEditor";
import { ProjectIssues } from "@/components/projects/ProjectIssues";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import { projectHref } from "@/lib/nav-core";
import type { Blocker } from "@/lib/new-project-wizard-core";
import { refusal as refused } from "@/lib/ops/outcome";
import { countIssues, markedIssues } from "@/lib/project-config-core";

/**
 * The project file the wizard settled on: shown as text, edited freely, checked by the agent while it rests (the verdict a
 * creation would get, each problem marked at its line), and written with one click. Nothing is written before that click.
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

  function submit() {
    if (server === null) return;
    create.run(
      () => createProjectAction(server, name, content),
      () => {
        toast.success(`Created ${name}`);
        router.push(projectHref(name));
      },
    );
  }

  const fail = create.failure;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <SparklesIcon aria-hidden className="size-4" />
          {proposed ? (proposed.edited ? "Edited by hand: the form above no longer changes it." : "Proposed from the form above. Edit the text freely.") : "Paste the file, or write it."}
        </p>
        <p role="status" className="flex items-center gap-1.5 text-foreground">
          <Verdict current={current} failure={failure} />
        </p>
      </div>
      <YamlEditor ref={editor} value={content} onChange={onChange} issues={markedIssues(issues)} readOnly={create.pending} label="Project file" className="h-[32rem]" />
      {issues.length > 0 && <ProjectIssues issues={issues} onSelectLine={(line) => editor.current?.scrollToLine(line)} />}
      {warnings.length > 0 && (
        <Notice tone="warning" title="Reachable by nobody">
          {warnings.join(", ")} answer{warnings.length === 1 ? "s" : ""} HTTP but {warnings.length === 1 ? "has" : "have"} no host, so no route: type a host above, or add a route in the file.
        </Notice>
      )}
      {fail && (
        <Notice title="The project was not created">
          {fail.error}
          {fail.issues.length > 0 && <ProjectIssues issues={fail.issues} onSelectLine={(line) => editor.current?.scrollToLine(line)} />}
          <StepUpAction error={fail.error} />
        </Notice>
      )}
      {blockers.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground" aria-label="What stops the creation">
          {blockers.map((b) => (
            <li key={`${b.field}-${b.message}`}>{b.message}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={submit} disabled={blocked || create.pending}>
          {create.pending ? "Creating…" : `Create ${name === "" ? "the project" : name}`}
        </Button>
        {proposed?.edited && onRegenerate && (
          <Button variant="outline" onClick={onRegenerate} disabled={create.pending}>
            <RotateCcwIcon /> Take the proposal back
          </Button>
        )}
      </div>
    </div>
  );
}
