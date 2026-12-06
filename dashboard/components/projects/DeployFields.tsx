"use client";

import { GitCommitHorizontalIcon, HistoryIcon } from "lucide-react";
import { describeField, Input, Label, Segmented } from "@/components/ui/form";
import type { ServiceKind } from "@/contract/types";
import { deployInput, versionOf } from "@/lib/image-ref-core";
import { deployInputError, deployModes, type DeployMode } from "@/lib/service-view-core";
import type { CommitChoice, CommitsState } from "@/lib/recent-commits-core";
import { cn } from "@/lib/utils";

export interface DeployValue {
  mode: DeployMode;
  value: string;
}

const MODE_LABEL: Record<DeployMode, string> = { tag: "Tag", digest: "Digest", version: "Version", sha: "Commit" };
const PLACEHOLDER: Record<DeployMode, string> = { tag: "v1.4.2", digest: "sha256:…", version: "2026.11.3", sha: "a1b2c3d" };
const HINT: Record<DeployMode, string> = {
  tag: "The name of an image version in its registry, such as v1.4.2. A tag can be moved to another image later.",
  digest: "The exact fingerprint of one image (sha256:…). It never changes, so nothing can move under it.",
  version: "A version identifier of the service, as its source names it.",
  sha: "A commit of the repository: it is built on your server, then deployed.",
};

/** The first way to say what to deploy that fits the kind; a service that builds from a repository starts on its commits. */
export const initialDeploy = (kind: ServiceKind, builds = false): DeployValue => ({ mode: builds ? "sha" : deployModes(kind)[0], value: "" });

/** What a version that ran before fills in: for an image, its tag (or its digest); for the other kinds, the version itself. */
function recentChoice(image: boolean, version: string): DeployValue | undefined {
  if (!image) return { mode: "version", value: version };
  const value = deployInput(version);
  if (value === "") return undefined;
  return { mode: value.startsWith("sha256:") ? "digest" : "tag", value };
}

/**
 * What to deploy, said the way the kind of service takes it: a tag or a digest for a container, a version for the others, a
 * commit for any that builds. Versions that ran before are offered under the input. `label` names the input.
 */
export function DeployFields({
  id,
  kind,
  label,
  state,
  onChange,
  recent = [],
  showError = false,
  autoFocus = false,
  commits = { status: "idle" },
}: {
  id: string;
  kind: ServiceKind;
  label: string;
  state: DeployValue;
  onChange: (next: DeployValue) => void;
  recent?: string[];
  showError?: boolean;
  autoFocus?: boolean;
  /** The commits of the service's branch, offered above the input when what to deploy is a commit. */
  commits?: CommitsState;
}) {
  const modes = deployModes(kind);
  const image = kind === "container" || kind === "database";
  const error = showError ? deployInputError(state.mode, state.value) : state.value === "" ? undefined : deployInputError(state.mode, state.value);
  const choices = state.mode === "sha" ? [] : recent.map((v) => ({ version: v, choice: recentChoice(image, v) })).filter((c): c is { version: string; choice: DeployValue } => c.choice !== undefined);
  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <Label htmlFor={id}>{label}</Label>
        {modes.length > 1 && (
          <Segmented
            size="xs"
            label={`${label}: what it is`}
            value={state.mode}
            onChange={(mode) => onChange({ mode, value: "" })}
            options={modes.map((m) => ({ value: m, label: MODE_LABEL[m] }))}
          />
        )}
      </div>
      {state.mode === "sha" && <CommitList commits={commits} value={state.value} onPick={(sha) => onChange({ mode: "sha", value: sha })} />}
      <Input
        value={state.value}
        autoFocus={autoFocus}
        placeholder={state.mode === "sha" && commits.status === "ready" ? "or paste another commit" : PLACEHOLDER[state.mode]}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(e) => onChange({ ...state, value: e.target.value })}
        className="font-mono text-[13px]"
        {...describeField(id, true, error)}
      />
      <p id={`${id}-hint`} className="text-xs leading-5 text-muted">
        {HINT[state.mode]}
      </p>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-danger-text">
          {error}
        </p>
      )}
      {choices.length > 0 && (
        <div className="grid gap-1.5">
          <span className="flex items-center gap-1.5 text-xs text-faint">
            <HistoryIcon className="size-3.5" aria-hidden />
            Ran before
          </span>
          <ul className="flex flex-wrap gap-1.5" aria-label="Versions that ran before">
            {choices.map(({ version, choice }) => {
              const on = state.mode === choice.mode && state.value === choice.value;
              return (
                <li key={version}>
                  <button
                    type="button"
                    title={version}
                    aria-pressed={on}
                    onClick={() => onChange(choice)}
                    className={cn(
                      "inline-flex h-6 items-center rounded-md px-2 font-mono text-[11.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      on ? "bg-accent-soft text-accent-text shadow-[inset_0_0_0_1px_var(--accent)]" : "bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)] hover:bg-sunken",
                    )}
                  >
                    {image ? versionOf(version) : version}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The recent commits of the branch as a list to pick from: the newest first and marked, what each says and who made it, how long ago. */
function CommitList({ commits, value, onPick }: { commits: CommitsState; value: string; onPick: (sha: string) => void }) {
  if (commits.status === "idle") return null;
  if (commits.status === "loading") return <p className="text-xs text-muted">Reading the latest commits…</p>;
  if (commits.status === "unavailable") return <p className="text-xs leading-5 text-muted">{commits.reason}</p>;
  if (commits.items.length === 0) return <p className="text-xs leading-5 text-muted">{commits.branch} has no commit yet: paste one.</p>;
  return (
    <div className="grid gap-1.5">
      <span className="flex items-center gap-1.5 text-xs text-faint">
        <GitCommitHorizontalIcon className="size-3.5" aria-hidden />
        Latest commits on {commits.branch}
      </span>
      <ul className="grid gap-1" aria-label={`Latest commits on ${commits.branch}`}>
        {commits.items.map((c, i) => (
          <CommitRow key={c.sha} commit={c} latest={i === 0} on={value.trim() !== "" && c.sha.startsWith(value.trim().toLowerCase())} onPick={onPick} />
        ))}
      </ul>
    </div>
  );
}

function CommitRow({ commit, latest, on, onPick }: { commit: CommitChoice; latest: boolean; on: boolean; onPick: (sha: string) => void }) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={on}
        title={commit.sha}
        onClick={() => onPick(commit.sha)}
        className={cn(
          "flex w-full min-w-0 items-baseline gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent",
          on ? "bg-accent-soft text-accent-text shadow-[inset_0_0_0_1px_var(--accent)]" : "bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)] hover:bg-sunken",
        )}
      >
        <span className="shrink-0 font-mono text-[12px]">{commit.short}</span>
        <span className="min-w-0 flex-1 truncate">{commit.message || "(no message)"}</span>
        {latest && <span className="shrink-0 rounded bg-sunken px-1.5 text-[10.5px] font-medium uppercase tracking-wide text-muted">Latest</span>}
        <span className="hidden shrink-0 text-xs text-muted sm:inline">{[commit.author, commit.age].filter((s) => s !== "").join(" · ")}</span>
      </button>
    </li>
  );
}
