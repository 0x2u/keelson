"use client";

import { HistoryIcon } from "lucide-react";
import { describeField, Input, Label, Segmented } from "@/components/ui/form";
import type { ServiceKind } from "@/contract/types";
import { deployInput, versionOf } from "@/lib/image-ref-core";
import { deployInputError, deployModes, type DeployMode } from "@/lib/service-view-core";
import { cn } from "@/lib/utils";

export interface DeployValue {
  mode: DeployMode;
  value: string;
}

const MODE_LABEL: Record<DeployMode, string> = { tag: "Tag", digest: "Digest", version: "Version", sha: "Commit" };
const PLACEHOLDER: Record<DeployMode, string> = { tag: "v1.4.2", digest: "sha256:…", version: "2026.11.3", sha: "a1b2c3d" };
const HINT: Record<DeployMode, string> = {
  tag: "A tag of the service's image, pulled from its registry.",
  digest: "An exact image, by its sha256 digest: nothing can move under it.",
  version: "A version identifier of the service, as its source names it.",
  sha: "A commit of the repository: it is built, then deployed.",
};

/** The first way to say what to deploy that fits the kind. */
export const initialDeploy = (kind: ServiceKind): DeployValue => ({ mode: deployModes(kind)[0], value: "" });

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
}: {
  id: string;
  kind: ServiceKind;
  label: string;
  state: DeployValue;
  onChange: (next: DeployValue) => void;
  recent?: string[];
  showError?: boolean;
  autoFocus?: boolean;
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
      <Input
        value={state.value}
        autoFocus={autoFocus}
        placeholder={PLACEHOLDER[state.mode]}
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
