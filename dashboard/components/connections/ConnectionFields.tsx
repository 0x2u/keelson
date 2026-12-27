"use client";

import { KeyRoundIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { CheckboxField, Field, Input, Switch, Textarea, TextField, describeField } from "@/components/ui/form";
import type { ConnectionType } from "@/contract/types";
import type { Draft, VariableRow } from "@/lib/connection-form-core";
import { formModel, type FormField } from "@/lib/connections-core";
import { withS3Address } from "@/lib/s3-address-core";

/**
 * The fields of a connection's form, generated from the registry's description of its type: a type the agent adds later has
 * its form here with no change. `stored` names the secrets the library already holds: they are never shown, so such a field
 * is "Set" with a Replace button, and an empty value keeps it.
 */
export function ConnectionFields({
  type,
  draft,
  onChange,
  errors,
  stored = [],
  idBase,
}: {
  type: ConnectionType;
  draft: Draft;
  onChange: (draft: Draft) => void;
  errors: Record<string, string>;
  stored?: readonly string[];
  idBase: string;
}) {
  const form = formModel(type);
  if (form.free === "variables") return <VariableRows rows={draft.rows} onChange={(rows) => onChange({ ...draft, rows })} errors={errors} idBase={idBase} />;
  const set = (name: string, value: string) => onChange({ ...draft, values: { ...draft.values, [name]: value } });
  // The address of a bucket fills the other fields once it is there whole: pasted, or typed and left.
  const setAddress = (value: string) => {
    const pasted = value.length > (draft.values.endpoint ?? "").length + 1;
    onChange({ ...draft, values: pasted ? withS3Address({ ...draft.values, endpoint: value }, true) : { ...draft.values, endpoint: value } });
  };
  const isAddress = (f: FormField) => type.name === "s3" && f.name === "endpoint";
  const plain = form.fields.filter((f) => !f.secret);
  const secret = form.fields.filter((f) => f.secret);
  return (
    <div className="grid gap-5">
      {plain.length > 0 && (
        <div className="grid gap-4">
          {plain.map((f) => (
            <OneField
              key={f.name}
              field={f}
              id={`${idBase}-${f.name}`}
              value={draft.values[f.name] ?? ""}
              onChange={(v) => (isAddress(f) ? setAddress(v) : set(f.name, v))}
              onBlur={isAddress(f) ? () => onChange({ ...draft, values: withS3Address(draft.values) }) : undefined}
              error={errors[f.name]}
              held={false}
            />
          ))}
        </div>
      )}
      {secret.length > 0 && (
        <div className="grid gap-4 rounded-xl bg-sunken/60 p-4 shadow-[inset_0_0_0_1px_var(--line)]">
          <p className="flex items-center gap-2 text-xs font-medium text-muted">
            <KeyRoundIcon aria-hidden className="size-3.5 text-faint" />
            Secret: stored encrypted, never shown again
          </p>
          {secret.map((f) => (
            <OneField key={f.name} field={f} id={`${idBase}-${f.name}`} value={draft.values[f.name] ?? ""} onChange={(v) => set(f.name, v)} error={errors[f.name]} held={stored.includes(f.name)} />
          ))}
        </div>
      )}
    </div>
  );
}

function OneField({ field, id, value, onChange, onBlur, error, held }: { field: FormField; id: string; value: string; onChange: (v: string) => void; onBlur?: () => void; error?: string; held: boolean }) {
  const hint =
    field.hint || field.env ? (
      <>
        {field.hint}
        {field.env && (
          <>
            {field.hint ? " " : null}Becomes <Code>{field.env}</Code> in a service that uses it.
          </>
        )}
      </>
    ) : undefined;
  if (field.input === "checkbox") {
    return <CheckboxField id={id} label={field.label} hint={hint} checked={value === "true"} onCheckedChange={(checked) => onChange(checked === true ? "true" : "")} />;
  }
  if (field.input === "secret") return <SecretInput field={field} id={id} value={value} onChange={onChange} error={error} held={held} hint={hint} />;
  return (
    <TextField
      id={id}
      label={field.label}
      hint={hint}
      error={error}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      optional={!field.required}
      type={field.input === "url" ? "url" : "text"}
      inputMode={field.input === "number" ? "numeric" : undefined}
      placeholder={field.input === "duration" ? "5m" : field.input === "url" ? "https://" : undefined}
      autoComplete="off"
      mono={field.input !== "text"}
    />
  );
}

/** A secret field: a stored one is "Set" until replaced; a new one is a masked input (a text area for a PEM key). Never prefilled. */
function SecretInput({ field, id, value, onChange, error, held, hint }: { field: FormField; id: string; value: string; onChange: (v: string) => void; error?: string; held: boolean; hint: ReactNode }) {
  const [replacing, setReplacing] = useState(false);
  if (held && !replacing && !error) {
    return (
      <Field id={id} label={field.label} hint={hint}>
        <div className="flex items-center gap-3">
          <Badge tone="success">
            <KeyRoundIcon aria-hidden />
            Set
          </Badge>
          <Button type="button" size="xs" onClick={() => setReplacing(true)}>
            Replace
          </Button>
        </div>
      </Field>
    );
  }
  const optional = !field.required || held;
  return (
    <Field id={id} label={field.label} hint={held ? <>Leave it empty to keep the value that is set.{hint ? <> {hint}</> : null}</> : hint} error={error} optional={optional}>
      {field.multiline ? (
        <Textarea
          name={id}
          rows={6}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={"-----BEGIN PRIVATE KEY-----\n…"}
          className="font-mono text-xs"
          {...describeField(id, Boolean(hint) || held, error)}
        />
      ) : (
        <Input name={id} type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" spellCheck={false} className="font-mono" {...describeField(id, Boolean(hint) || held, error)} />
      )}
    </Field>
  );
}

/** The variables of a `variables` connection: a name, a value and whether it is secret. A secret that is held can be replaced, not removed (the agent has no way to unset one). */
function VariableRows({ rows, onChange, errors, idBase }: { rows: VariableRow[]; onChange: (rows: VariableRow[]) => void; errors: Record<string, string>; idBase: string }) {
  const update = (index: number, patch: Partial<VariableRow>) => onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  return (
    <Field id={`${idBase}-rows`} label="Variables" group error={errors[""]} hint="A secret is kept encrypted and never shown again; a plain value is written in the server's file.">
      <div className="grid gap-2">
        {rows.length === 0 && <p className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-faint">No variable yet: add the first one.</p>}
        {rows.map((row, index) => {
          const error = errors[row.key.trim()];
          return (
            <div key={index} className="grid gap-1.5 rounded-xl bg-sunken/60 p-2.5 shadow-[inset_0_0_0_1px_var(--line)]">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label="Name"
                  className="w-full font-mono text-xs sm:w-44"
                  value={row.key}
                  disabled={row.stored}
                  placeholder="NAME"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => update(index, { key: e.target.value })}
                />
                <Input
                  aria-label={row.stored ? "New value (leave empty to keep)" : "Value"}
                  id={`${idBase}-row-${index}`}
                  className="min-w-40 flex-1 font-mono text-xs"
                  type={row.secret ? "password" : "text"}
                  value={row.value}
                  placeholder={row.stored ? "Set: type to replace" : "value"}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => update(index, { value: e.target.value })}
                />
                <label className="flex items-center gap-2 text-xs text-muted">
                  <Switch checked={row.secret} disabled={row.stored} onCheckedChange={(on) => update(index, { secret: on })} aria-label="Secret" />
                  Secret
                </label>
                {!row.stored && (
                  <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove this variable" onClick={() => onChange(rows.filter((_, i) => i !== index))}>
                    <Trash2Icon aria-hidden />
                  </Button>
                )}
              </div>
              {error && (
                <p role="alert" className="px-1 text-xs font-medium text-danger-text">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        <div>
          <Button type="button" size="sm" onClick={() => onChange([...rows, { key: "", value: "", secret: true, stored: false }])}>
            <PlusIcon aria-hidden />
            Add a variable
          </Button>
        </div>
      </div>
    </Field>
  );
}
