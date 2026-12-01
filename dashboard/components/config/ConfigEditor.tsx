"use client";

import { CircleAlertIcon, CircleCheckIcon, LoaderCircleIcon, SaveIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { YamlEditor, type YamlEditorHandle } from "@/components/config/YamlEditor";
import { ProjectIssues } from "@/components/projects/ProjectIssues";
import { RelativeTime } from "@/components/relative-time";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import type { ConfigOutcome, Issue, ValidateResult } from "@/contract/types";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { countIssues, issueSummary, markedIssues, refusalOf, savedText, type SaveRefusal } from "@/lib/project-config-core";

/** How long the draft must rest before the agent is asked what it thinks of it. */
const DEBOUNCE_MS = 600;

/** The agent's verdict on one exact text; `failure` when it could not be asked. */
interface Checked {
  text: string;
  issues: Issue[];
  failure?: string;
}

/** What the editor needs of the file it edits: where to check a text and where to save it. Server Actions bound to one project or to the server. */
export interface ConfigTarget {
  check: (content: string) => Promise<ActionOutcome<ValidateResult>>;
  save: (content: string, baseHash: string, force: boolean) => Promise<ActionOutcome<ConfigOutcome>>;
}

/**
 * The verdict line under the editor: what the agent said of the text now in it, in words and an icon (colour is never the only
 * carrier). `current` is null while the verdict of this exact text is awaited.
 */
export function Verdict({ current, failure }: { current: { issues: Issue[] } | null; failure?: string }) {
  if (current === null) {
    return (
      <>
        <LoaderCircleIcon aria-hidden className="size-4 animate-spin text-muted-foreground" />
        Checking…
      </>
    );
  }
  if (failure) {
    return (
      <>
        <CircleAlertIcon aria-hidden className="size-4 text-destructive" />
        Could not check: {failure}
      </>
    );
  }
  const counts = countIssues(current.issues);
  if (counts.errors > 0) {
    return (
      <>
        <CircleAlertIcon aria-hidden className="size-4 text-destructive" />
        {issueSummary(counts)}
      </>
    );
  }
  if (counts.warnings > 0) {
    return (
      <>
        <TriangleAlertIcon aria-hidden className="size-4 text-warning" />
        {issueSummary(counts)}
      </>
    );
  }
  return (
    <>
      <CircleCheckIcon aria-hidden className="size-4 text-success" />
      {issueSummary(counts)}
    </>
  );
}

/**
 * The live check of a draft: after the text rests for a moment the agent is asked (a dry run, the verdict a save would get) and
 * each problem is marked at its line. `current` is the verdict of this exact text, null while it is awaited; an unchanged text
 * has the verdict of the file as loaded.
 */
export function useLiveCheck(draft: string, loaded: { text: string; issues: Issue[] }, check: ConfigTarget["check"]) {
  const [checked, setChecked] = useState<Checked | null>(null);
  const dirty = draft !== loaded.text;
  // The latest check function is read when the timer fires: a caller that rebuilds it every render does not restart the wait.
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  });
  useEffect(() => {
    if (!dirty) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const r = await latest.current(draft);
        if (live) setChecked(r.ok ? { text: draft, issues: r.value.issues } : { text: draft, issues: r.issues, failure: r.issues.length > 0 ? undefined : r.error });
      } catch {
        if (live) setChecked({ text: draft, issues: [], failure: "The check could not run." });
      }
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [draft, dirty]);
  const current = !dirty ? { issues: loaded.issues } : checked?.text === draft ? checked : null;
  return { current, failure: dirty && checked?.text === draft ? checked.failure : undefined, dirty };
}

/**
 * A configuration file as text, checked by the agent while you type, with the line of each problem marked in the margin. It is
 * the one editor of a project's file, of the server's file and of the new-project wizard's proposal. Mount it with `key={hash}`:
 * a saved or reloaded file starts a fresh draft. A save names the hash the editor read: a file changed under it is refused, and
 * the operator chooses between the new file and their draft.
 */
export function ConfigEditor({
  target,
  label,
  content,
  hash,
  modifiedAt,
  loadedIssues,
  canEdit,
  note,
}: {
  target: ConfigTarget;
  /** The accessible name of the text area. */
  label: string;
  content: string;
  hash: string;
  modifiedAt: string;
  loadedIssues: Issue[];
  canEdit: boolean;
  /** What the line above the editor says besides when the file was written. */
  note?: string;
}) {
  const [draft, setDraft] = useState(content);
  const [baseHash, setBaseHash] = useState(hash);
  const [refusal, setRefusal] = useState<SaveRefusal | null>(null);
  const editor = useRef<YamlEditorHandle>(null);
  const save = useOpAction();
  const { current, failure: checkFailure, dirty } = useLiveCheck(draft, { text: content, issues: loadedIssues }, target.check);
  const issues = current?.issues ?? [];
  const blocked = countIssues(issues).errors > 0;

  function submit(force = false, onHash = baseHash) {
    setRefusal(null);
    save.run(
      () => target.save(draft, onHash, force),
      (o) => toast.success(savedText({ unchanged: o.unchanged, version: o.version, warnings: o.issues.filter((i) => i.severity !== "error").length })),
    );
  }

  // A refusal is an answer to a click: it is read once, from the action's failure.
  const failure = save.failure;
  const [seen, setSeen] = useState<typeof failure>(null);
  if (failure !== seen) {
    setSeen(failure);
    setRefusal(failure ? refusalOf({ code: failure.code, message: failure.error, issues: failure.issues, hash: failure.hash }) : null);
  }

  function discard() {
    setDraft(content);
    setBaseHash(hash);
    setRefusal(null);
    save.clear();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <p>
          On disk since <RelativeTime at={modifiedAt} />. {note ?? "Secrets never appear in the file: a value that looks like one is hidden."}
        </p>
        <p role="status" className="flex items-center gap-1.5 text-foreground">
          <Verdict current={current} failure={checkFailure} />
        </p>
      </div>
      <YamlEditor ref={editor} value={draft} onChange={setDraft} issues={markedIssues(issues)} readOnly={!canEdit || save.pending} label={label} className="h-[28rem]" />
      {issues.length > 0 && <ProjectIssues issues={issues} onSelectLine={(line) => editor.current?.scrollToLine(line)} />}
      {refusal?.kind === "changed" && (
        <Notice tone="warning" title="The file changed since you opened it">
          Somebody saved another version while you were editing. Keep your draft and save it over the new version, or drop it and read the new one.
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                setBaseHash(refusal.hash);
                submit(false, refusal.hash);
              }}
            >
              Save my draft over it
            </Button>
            <Button size="sm" variant="outline" onClick={discard}>
              Discard my draft
            </Button>
          </div>
        </Notice>
      )}
      {refusal?.kind === "acknowledge" && (
        <Notice tone="warning" title="These changes need your word">
          <ProjectIssues issues={refusal.issues} />
          <div className="mt-2">
            <Button size="sm" onClick={() => submit(true)}>
              Save anyway
            </Button>
          </div>
        </Notice>
      )}
      {refusal?.kind === "invalid" && (
        <Notice title="The file was refused">
          <ProjectIssues issues={refusal.issues} onSelectLine={(line) => editor.current?.scrollToLine(line)} />
        </Notice>
      )}
      {refusal?.kind === "other" && (
        <Notice title="Not saved">
          {refusal.message}
          <StepUpAction error={refusal.message} />
        </Notice>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => submit()} disabled={!dirty || blocked || current === null || save.pending}>
            <SaveIcon /> {save.pending ? "Saving…" : "Save"}
          </Button>
          {dirty && (
            <Button variant="outline" onClick={discard} disabled={save.pending}>
              Discard changes
            </Button>
          )}
          {blocked && <span className="text-sm text-muted-foreground">Fix the errors to save.</span>}
        </div>
      )}
    </div>
  );
}
