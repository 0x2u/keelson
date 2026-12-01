"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deployInputError, deployModes, type DeployMode } from "@/lib/service-view-core";
import type { ServiceKind } from "@/contract/types";
import { cn } from "@/lib/utils";

export interface DeployValue {
  mode: DeployMode;
  value: string;
}

const MODE_LABEL: Record<DeployMode, string> = { tag: "Tag", digest: "Digest", version: "Version", sha: "Commit" };
const PLACEHOLDER: Record<DeployMode, string> = { tag: "v1.4.2", digest: "sha256:…", version: "2026.11.3", sha: "a1b2c3d" };

/** The first way to say what to deploy that fits the kind. */
export const initialDeploy = (kind: ServiceKind): DeployValue => ({ mode: deployModes(kind)[0], value: "" });

/**
 * What to deploy, said the way the kind of service takes it: a tag or a digest for a container, a version for the others, a
 * commit for any that builds. Versions that ran before are offered as chips. `label` names the input for a screen reader.
 */
export function DeployFields({ id, kind, label, state, onChange, recent = [], showError = false, autoFocus = false }: { id: string; kind: ServiceKind; label: string; state: DeployValue; onChange: (next: DeployValue) => void; recent?: string[]; showError?: boolean; autoFocus?: boolean }) {
  const modes = deployModes(kind);
  const error = showError || state.value !== "" ? deployInputError(state.mode, state.value) : undefined;
  const shown = showError ? error : state.value === "" ? undefined : error;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        {modes.length > 1 && (
          <div role="radiogroup" aria-label={`${label}: what it is`} className="flex gap-1">
            {modes.map((m) => (
              <Button key={m} type="button" size="sm" variant={m === state.mode ? "secondary" : "ghost"} role="radio" aria-checked={m === state.mode} onClick={() => onChange({ mode: m, value: "" })}>
                {MODE_LABEL[m]}
              </Button>
            ))}
          </div>
        )}
      </div>
      <Input id={id} value={state.value} autoFocus={autoFocus} placeholder={PLACEHOLDER[state.mode]} spellCheck={false} autoComplete="off" aria-invalid={shown !== undefined} aria-describedby={shown ? `${id}-error` : undefined} onChange={(e) => onChange({ ...state, value: e.target.value })} className="font-mono" />
      {shown && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {shown}
        </p>
      )}
      {recent.length > 0 && (state.mode === "tag" || state.mode === "version") && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Versions that ran before">
          {recent.map((v) => (
            <li key={v}>
              <button type="button" className={cn("rounded-md border bg-muted px-1.5 py-0.5 font-mono text-xs hover:bg-accent", state.value === v && "border-ring")} onClick={() => onChange({ ...state, value: v })}>
                {v}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
