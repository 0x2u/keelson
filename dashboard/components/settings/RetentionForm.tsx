"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { saveRetentionAction } from "@/app/retention-actions";
import { ActionError, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { Field, Input, Select, TextField, describeField } from "@/components/ui/form";
import { DURATION_KEYS, DURATION_LABELS, UNIT_OPTIONS, retentionOps, type DurationKey, type RetentionDraft, type RetentionUnit } from "@/lib/retention-core";

function DurationField({ id, label, hint, error, value, onChange, disabled }: { id: string; label: string; hint: string; error?: string; value: RetentionDraft[DurationKey]; onChange: (next: RetentionDraft[DurationKey]) => void; disabled: boolean }) {
  return (
    <Field id={id} label={label} hint={hint} error={error} group>
      <div className="flex gap-2">
        <Input
          {...describeField(id, true, error)}
          aria-label={`${label}, amount`}
          value={value.amount}
          onChange={(event) => onChange({ ...value, amount: event.target.value })}
          inputMode="numeric"
          autoComplete="off"
          disabled={disabled}
          className="tabular font-mono text-[13px]"
        />
        <Select aria-label={`${label}, unit`} value={value.unit} onValueChange={(unit) => onChange({ ...value, unit: unit as RetentionUnit })} disabled={disabled} options={UNIT_OPTIONS} className="w-28 shrink-0" />
      </div>
    </Field>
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
  const changed = built.ok && built.ops.length > 0;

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
      {readOnly && <Callout tone="muted">This agent has no engine to act with: it refuses every change.</Callout>}
      {!readOnly && baseHash === null && <Callout tone="warning">{"The server's file could not be read just now, so the retention cannot be changed. Reload the page to try again."}</Callout>}
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          id={`${base}-deployments`}
          label="Deployments kept"
          hint="Per service of an environment: the newest ones stay, the older ones are dropped."
          error={shown("deployments")}
          value={draft.deployments}
          onChange={(e) => setDraft((d) => ({ ...d, deployments: e.target.value }))}
          inputMode="numeric"
          readOnly={locked}
          mono
          inputClassName="tabular"
        />
        {DURATION_KEYS.map((key) => (
          <DurationField
            key={key}
            id={`${base}-${key}`}
            label={DURATION_LABELS[key].label}
            hint={DURATION_LABELS[key].help}
            error={shown(key)}
            value={draft[key]}
            onChange={(next) => setDraft((d) => ({ ...d, [key]: next }))}
            disabled={locked}
          />
        ))}
      </div>
      <ActionError error={error} />
      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        <p className="mr-auto text-xs text-muted">Written to platform.retention in the server&apos;s file; older history is dropped at the next cleanup.</p>
        {changed && !locked && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(initial)} disabled={pending}>
            Reset
          </Button>
        )}
        <Button type="submit" variant="primary" size="sm" loading={pending} disabled={locked}>
          Save retention
        </Button>
      </div>
    </form>
  );
}
