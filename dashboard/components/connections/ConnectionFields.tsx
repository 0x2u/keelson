"use client";

import { useState } from "react";
import { CheckboxField, FieldShell, TextAreaField, TextField } from "@/components/forms/fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ConnectionType } from "@/contract/types";
import type { Draft, VariableRow } from "@/lib/connection-form-core";
import { formModel, type FormField } from "@/lib/connections-core";
import { ICONS } from "@/lib/icons";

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
  return (
    <div className="grid gap-4">
      {form.fields.map((f) => (
        <Field key={f.name} field={f} id={`${idBase}-${f.name}`} value={draft.values[f.name] ?? ""} onChange={(v) => set(f.name, v)} error={errors[f.name]} held={stored.includes(f.name)} />
      ))}
    </div>
  );
}

function Field({ field, id, value, onChange, error, held }: { field: FormField; id: string; value: string; onChange: (v: string) => void; error?: string; held: boolean }) {
  const help = field.env ? (
    <>
      Becomes <span className="font-mono">{field.env}</span> in a service that uses it.
    </>
  ) : undefined;
  if (field.input === "checkbox") {
    return <CheckboxField id={id} label={field.label} help={help} checked={value === "true"} onChange={(checked) => onChange(checked ? "true" : "")} />;
  }
  if (field.input === "secret") return <SecretField field={field} id={id} value={value} onChange={onChange} error={error} held={held} help={help} />;
  return (
    <TextField
      id={id}
      label={field.label}
      help={help}
      error={error}
      value={value}
      onChange={onChange}
      required={false}
      optional={!field.required}
      type={field.input === "url" ? "url" : "text"}
      inputMode={field.input === "number" ? "numeric" : undefined}
      placeholder={field.input === "duration" ? "5m" : undefined}
    />
  );
}

/** A secret field: a stored one is "Set" until replaced; a new one is a masked input. Never prefilled. */
function SecretField({ field, id, value, onChange, error, held, help }: { field: FormField; id: string; value: string; onChange: (v: string) => void; error?: string; held: boolean; help: React.ReactNode }) {
  const [replacing, setReplacing] = useState(false);
  if (held && !replacing && !error) {
    return (
      <FieldShell id={id} label={field.label} help={help}>
        <div className="flex items-center gap-3">
          <Badge variant="success">
            <ICONS.secret aria-hidden />
            Set
          </Badge>
          <Button type="button" variant="outline" size="sm" onClick={() => setReplacing(true)}>
            Replace
          </Button>
        </div>
      </FieldShell>
    );
  }
  if (field.multiline) {
    return <TextAreaField id={id} label={field.label} help={help} error={error} value={value} onChange={onChange} optional={!field.required} mono autoComplete="off" rows={6} />;
  }
  return (
    <TextField
      id={id}
      label={field.label}
      help={help}
      error={error}
      value={value}
      onChange={onChange}
      type="password"
      optional={!field.required}
      autoComplete="new-password"
      inputClassName="font-mono"
    />
  );
}

/** The variables of a `variables` connection: a name, a value and whether it is secret. A secret that is held can be replaced, not removed (the agent has no way to unset one). */
function VariableRows({ rows, onChange, errors, idBase }: { rows: VariableRow[]; onChange: (rows: VariableRow[]) => void; errors: Record<string, string>; idBase: string }) {
  const update = (index: number, patch: Partial<VariableRow>) => onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  return (
    <FieldShell id={`${idBase}-rows`} label="Variables" group error={errors[""]} help="A secret is kept encrypted and never shown again; a plain value is written in the server's file.">
      <div className="grid gap-3">
        {rows.map((row, index) => {
          const rowId = `${idBase}-row-${index}`;
          const error = errors[row.key.trim()];
          return (
            <div key={index} className="grid gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label="Name"
                  className="w-44 font-mono text-xs"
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
                  id={rowId}
                  className="min-w-40 flex-1 font-mono text-xs"
                  type={row.secret ? "password" : "text"}
                  value={row.value}
                  placeholder={row.stored ? "Set: type to replace" : "value"}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => update(index, { value: e.target.value })}
                />
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" className="size-4 accent-primary" checked={row.secret} disabled={row.stored} onChange={(e) => update(index, { secret: e.target.checked })} />
                  Secret
                </label>
                {!row.stored && (
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove this variable" onClick={() => onChange(rows.filter((_, i) => i !== index))}>
                    <ICONS.remove aria-hidden />
                  </Button>
                )}
              </div>
              {error && (
                <p role="alert" className="text-xs font-medium text-destructive-text">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, { key: "", value: "", secret: true, stored: false }])}>
            <ICONS.add aria-hidden />
            Add a variable
          </Button>
        </div>
      </div>
    </FieldShell>
  );
}
