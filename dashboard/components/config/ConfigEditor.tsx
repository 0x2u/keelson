"use client";

import { CircleAlertIcon, CircleCheckIcon, FileDiffIcon, LoaderCircleIcon, LockIcon, SaveIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toastSaved } from "@/components/config/saved-toast";
import { DiffView } from "@/components/config/DiffView";
import { YamlEditor, type YamlEditorHandle } from "@/components/config/YamlEditor";
import { useCan } from "@/components/kit/access";
import { ActionError, useOpAction } from "@/components/kit/actions";
import { ProjectIssues } from "@/components/projects/ProjectIssues";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Kbd } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { Sheet, SheetContent } from "@/components/ui/overlay";
import { RelativeTime } from "@/components/ui/time";
import type { ConfigOutcome, Issue, ValidateResult } from "@/contract/types";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { countIssues, issueSummary, markedIssues, refusalOf, savedText, type SaveRefusal } from "@/lib/project-config-core";
import { cn } from "@/lib/utils";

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

type VerdictTone = "pending" | "danger" | "warning" | "success";

function verdictTone(current: { issues: Issue[] } | null, failure?: string): VerdictTone {
  if (current === null) return "pending";
  if (failure) return "danger";
  const counts = countIssues(current.issues);
  return counts.errors > 0 ? "danger" : counts.warnings > 0 ? "warning" : "success";
}

/**
 * What the agent said of the text now in the editor, in words and an icon (colour is never the only carrier). `current` is
 * null while the verdict of this exact text is awaited.
 */
export function Verdict({ current, failure }: { current: { issues: Issue[] } | null; failure?: string }) {
  const tone = verdictTone(current, failure);
  if (tone === "pending") {
    return (
      <>
        <LoaderCircleIcon aria-hidden className="size-4 shrink-0 animate-spin text-muted" />
        Checking…
      </>
    );
  }
  if (failure) {
    return (
      <>
        <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-danger-text" />
        Could not check: {failure}
      </>
    );
  }
  const Icon = tone === "danger" ? CircleAlertIcon : tone === "warning" ? TriangleAlertIcon : CircleCheckIcon;
  return (
    <>
      <Icon aria-hidden className={cn("size-4 shrink-0", tone === "danger" ? "text-danger-text" : tone === "warning" ? "text-warning-text" : "text-success-text")} />
      {issueSummary(countIssues(current?.issues ?? []))}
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

const VERDICT_BOX: Record<VerdictTone, string> = {
  pending: "bg-raised text-fg",
  danger: "bg-danger-soft text-fg",
  warning: "bg-warning-soft text-fg",
  success: "bg-success-soft text-fg",
};

/** The live verdict as a panel: the summary, then every problem with a jump to its line. */
export function CheckPanel({
  current,
  failure,
  dirty,
  idle,
  about,
  onSelectLine,
}: {
  current: { issues: Issue[] } | null;
  failure?: string;
  dirty: boolean;
  /** Nothing to check yet: this says why, instead of a verdict. */
  idle?: string;
  /** The line under the title, when the default (a file and its draft) does not fit. */
  about?: string;
  onSelectLine?: (line: number) => void;
}) {
  const issues = idle ? [] : (current?.issues ?? []);
  const tone = idle ? "pending" : verdictTone(current, failure);
  return (
    <Card>
      <CardHeader title="Live check" titleAs="h3" description={about ?? (dirty ? "Your draft, as the agent reads it. A save gets the same verdict." : "The file as it is on disk. Edit it: the agent checks the text as you type.")} />
      <CardBody className="grid gap-3">
        <p role="status" aria-live="polite" className={cn("flex items-center gap-2 rounded-lg px-3 py-2.5 text-[13px] font-medium", VERDICT_BOX[tone], idle && "font-normal text-muted")}>
          {idle ?? <Verdict current={current} failure={failure} />}
        </p>
        {issues.length > 0 && <ProjectIssues issues={issues} onSelectLine={onSelectLine} />}
      </CardBody>
    </Card>
  );
}

/**
 * A configuration file as text, checked by the agent while you type, with the line of each problem marked in the margin: the
 * editor at the left, the live verdict (and whatever the page adds in `aside`: versions, a danger zone) at the right on wide
 * screens. A new file from the server (a live refresh, a save) replaces the text when there is no draft; a draft is kept, and
 * the operator is told. A save names the hash the editor read: a file changed under it is refused, and the operator chooses
 * between the new file and their draft.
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
  title = "The file",
  aside,
  line,
}: {
  target: ConfigTarget;
  /** The accessible name of the text area. */
  label: string;
  content: string;
  hash: string;
  modifiedAt: string;
  loadedIssues: Issue[];
  canEdit: boolean;
  /** What the line under the editor says about the file (default: how secrets show). */
  note?: string;
  /** The title of the editor's card (a file name). */
  title?: ReactNode;
  /** More panels under the live check (versions, actions). */
  aside?: ReactNode;
  /** The line to show and put the cursor on when the page opens (a link to a service's place in the file). */
  line?: number;
}) {
  const admin = useCan("admin");
  const [draft, setDraft] = useState(content);
  const [baseHash, setBaseHash] = useState(hash);
  const [refusal, setRefusal] = useState<SaveRefusal | null>(null);
  const [review, setReview] = useState(false);
  // The file the draft started from. A new one replaces a clean text (or follows our own save); a draft stays, flagged.
  const [loaded, setLoaded] = useState({ hash, content });
  const [external, setExternal] = useState(false);
  if (hash !== loaded.hash) {
    setLoaded({ hash, content });
    if (draft === loaded.content || hash === baseHash) {
      setDraft(content);
      setBaseHash(hash);
      setExternal(false);
    } else {
      setExternal(true);
    }
  }
  const editor = useRef<YamlEditorHandle>(null);
  const save = useOpAction();
  const { current, failure: checkFailure, dirty } = useLiveCheck(draft, { text: content, issues: loadedIssues }, target.check);
  const issues = current?.issues ?? [];
  const blocked = countIssues(issues).errors > 0;
  const canSave = canEdit && dirty && !blocked && current !== null && !save.pending;
  const jump = (line: number) => editor.current?.scrollToLine(line);
  useEffect(() => {
    if (line) editor.current?.scrollToLine(line);
  }, [line]);

  function submit(force = false, onHash = baseHash) {
    setRefusal(null);
    save.run(
      () => target.save(draft, onHash, force),
      (o) => {
        setBaseHash(o.hash);
        setExternal(false);
        toastSaved(o, savedText({ unchanged: o.unchanged, version: o.version, warnings: o.issues.filter((i) => i.severity !== "error").length }), null);
      },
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
    setExternal(false);
    setReview(false);
    save.clear();
  }

  // A draft is not lost by closing the tab without a word.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start">
      <div
        className="grid min-w-0 gap-4"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            if (canSave) submit();
          }
        }}
      >
        {!canEdit && (
          <Callout tone="muted" icon={<LockIcon />} title="Read-only">
            {admin ? "The file can be read here, not changed: this server takes no change from the dashboard." : "The file can be read here. Changing it takes an admin."}
          </Callout>
        )}
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <h2 className="text-[15px] font-semibold text-fg">{title}</h2>
              {dirty ? (
                <Badge tone="accent">Unsaved changes</Badge>
              ) : (
                <span className="text-xs text-muted">
                  On disk since <RelativeTime at={modifiedAt} />
                </span>
              )}
              <span role="status" className="flex items-center gap-1.5 text-xs text-muted xl:hidden">
                <Verdict current={current} failure={checkFailure} />
              </span>
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                {dirty && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setReview(true)}>
                      <FileDiffIcon />
                      Review
                    </Button>
                    <Button variant="ghost" size="sm" onClick={discard} disabled={save.pending}>
                      <Undo2Icon />
                      Discard changes
                    </Button>
                  </>
                )}
                <Button variant="primary" size="sm" onClick={() => submit()} disabled={!canSave} loading={save.pending}>
                  <SaveIcon />
                  {save.pending ? "Saving…" : "Save"}
                </Button>
              </div>
            )}
          </div>

          {(refusal || external || (canEdit && blocked)) && (
            <div className="grid gap-3 border-b px-4 py-3">
              {canEdit && blocked && !refusal && <p className="text-[13px] text-muted">Fix the errors to save.</p>}
              {external && !refusal && (
                <Callout
                  tone="info"
                  title="A new version of the file arrived"
                  actions={
                    <Button size="sm" variant="ghost" onClick={discard}>
                      Read the new one
                    </Button>
                  }
                >
                  Somebody changed the file while you were editing. Your draft is kept; saving it asks whether to put it over the new version.
                </Callout>
              )}
              {refusal?.kind === "changed" && (
                <Callout
                  tone="warning"
                  title="The file changed since you opened it"
                  actions={
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          setBaseHash(refusal.hash);
                          submit(false, refusal.hash);
                        }}
                      >
                        Save my draft over it
                      </Button>
                      <Button size="sm" variant="ghost" onClick={discard}>
                        Discard my draft
                      </Button>
                    </>
                  }
                >
                  Somebody saved another version while you were editing. Keep your draft and save it over the new version, or drop it and read the new one.
                </Callout>
              )}
              {refusal?.kind === "acknowledge" && (
                <Callout
                  tone="warning"
                  title="These changes need your word"
                  actions={
                    <Button size="sm" variant="primary" onClick={() => submit(true)}>
                      Save anyway
                    </Button>
                  }
                >
                  <ProjectIssues issues={refusal.issues} onSelectLine={jump} className="mt-2" />
                </Callout>
              )}
              {refusal?.kind === "invalid" && (
                <Callout tone="danger" title="The file was refused">
                  <ProjectIssues issues={refusal.issues} onSelectLine={jump} className="mt-2" />
                </Callout>
              )}
              {refusal?.kind === "other" && <ActionError error={`Not saved: ${refusal.message}`} />}
            </div>
          )}

          <YamlEditor
            ref={editor}
            value={draft}
            onChange={setDraft}
            issues={markedIssues(issues)}
            readOnly={!canEdit || save.pending}
            label={label}
            className="h-[min(70vh,46rem)] min-h-80 rounded-none shadow-none focus-within:shadow-[inset_0_0_0_1px_var(--accent)]"
          />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t px-4 py-2 text-xs text-muted">
            <span>{note ?? "Secrets never appear in the file: a value that looks like one is hidden."}</span>
            {canEdit && (
              <span className="hidden items-center gap-1.5 sm:flex">
                <Kbd>⌘S</Kbd> saves · <Kbd>Esc</Kbd> then <Kbd>Tab</Kbd> leaves the editor
              </span>
            )}
          </div>
        </Card>
      </div>

      <div className="grid min-w-0 gap-4 xl:sticky xl:top-20">
        <CheckPanel current={current} failure={checkFailure} dirty={dirty} onSelectLine={jump} />
        {aside}
      </div>

      <Sheet open={review} onOpenChange={setReview}>
        <SheetContent
          width="max-w-3xl"
          title="Your changes"
          description="The file on disk, then your draft."
          actions={
            canEdit && (
              <Button
                variant="primary"
                size="sm"
                disabled={!canSave}
                onClick={() => {
                  setReview(false);
                  submit();
                }}
              >
                <SaveIcon />
                Save
              </Button>
            )
          }
        >
          <div className="p-4">
            <DiffView before={content} after={draft} identical="Your draft is the file as it is on disk." />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
