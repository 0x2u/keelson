"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { saveRetentionAction } from "@/app/retention-actions";
import { FieldShell, TextField, describeField } from "@/components/forms/fields";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import { DURATION_KEYS, DURATION_LABELS, UNIT_OPTIONS, retentionOps, type DurationKey, type RetentionDraft, type RetentionUnit } from "@/lib/retention-core";

function DurationField({ id, label, help, error, value, onChange, disabled }: { id: string; label: string; help: string; error?: string; value: RetentionDraft[DurationKey]; onChange: (next: RetentionDraft[DurationKey]) => void; disabled: boolean }) {
  return (
    <FieldShell id={id} label={label} help={help} error={error} group>
      <div className="flex gap-2">
        <Input
          {...describeField(id, true, error)}
          aria-label={`${label}, amount`}
          value={value.amount}
          onChange={(event) => onChange({ ...value, amount: event.target.value })}
          inputMode="numeric"
          autoComplete="off"
          disabled={disabled}
          className="font-mono"
        />
        <Select value={value.unit} onValueChange={(unit) => onChange({ ...value, unit: unit as RetentionUnit })} disabled={disabled}>
          <SelectTrigger aria-label={`${label}, unit`} className="w-28 shrink-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {UNIT_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </FieldShell>
  );
}

/**
 * The retention of one server, edited as numbers and units and written to `platform.retention` of its file. Only what differs
 * from what is in force is written. `baseHash` is null when the file could not be read: the form then cannot save.
 */
export function RetentionForm({ serverId, baseHash, initial, readOnly }: { serverId: string; baseHash: string | null; initial: RetentionDraft; readOnly: boolean }) {
  const base = useId();
  const { pending, error, run } = useOpAction();
  const [draft, setDraft] = useState<RetentionDraft>(initial);
  const [submitted, setSubmitted] = useState(false);
  const built = retentionOps(initial, draft);
  const errors = built.ok ? {} : built.errors;
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : undefined);
  const locked = readOnly || baseHash === null;

  function save() {
    setSubmitted(true);
    if (!built.ok || baseHash === null) return;
    run(
      () => saveRetentionAction(serverId, baseHash, initial, draft),
      (o) => toast.success(o.unchanged ? "Nothing to change" : "Saved the retention"),
    );
  }

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {readOnly && <Notice tone="info">This agent has no engine to act with: it refuses every change.</Notice>}
      {!readOnly && baseHash === null && <Notice tone="warning">{"The server's file could not be read just now, so the retention cannot be changed. Reload the page to try again."}</Notice>}
      {error !== null && (
        <Notice title="Not saved" action={<StepUpAction error={error} />}>
          {error}
        </Notice>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          id={`${base}-deployments`}
          label="Deployments kept"
          help="Per service of an environment: the newest ones stay, the older ones are dropped."
          error={shown("deployments")}
          value={draft.deployments}
          onChange={(deployments) => setDraft((d) => ({ ...d, deployments }))}
          inputMode="numeric"
          readOnly={locked}
          mono
        />
        {DURATION_KEYS.map((key) => (
          <DurationField
            key={key}
            id={`${base}-${key}`}
            label={DURATION_LABELS[key].label}
            help={DURATION_LABELS[key].help}
            error={shown(key)}
            value={draft[key]}
            onChange={(next) => setDraft((d) => ({ ...d, [key]: next }))}
            disabled={locked}
          />
        ))}
      </div>
      <div>
        <Button type="submit" loading={pending} disabled={locked}>
          Save retention
        </Button>
      </div>
    </form>
  );
}
