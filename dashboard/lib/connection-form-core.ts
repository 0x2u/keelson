import type { ConnectionType } from "@/contract/types";
import { formModel, nameIssues, validateFields, validateSecrets, type FieldIssue } from "@/lib/connections-core";
import { withS3Address } from "@/lib/s3-address-core";

// The state of the form that adds or edits a connection, and what it becomes when it is sent. The form is generated from the
// registry (formModel); this keeps what the person typed and turns it into the operation's input, with the same checks the
// operation makes so that the problems show before the request does. Pure: the dialog only renders it.

/** One variable of a `variables` connection. */
export interface VariableRow {
  key: string;
  value: string;
  secret: boolean;
  /** A secret the library already holds: its value is never sent back, so an empty value means "keep it". */
  stored: boolean;
}

export interface Draft {
  name: string;
  /** What was typed for each field of the type, secret or not, by field name. */
  values: Record<string, string>;
  /** The variables of a free `variables` connection. */
  rows: VariableRow[];
}

export const emptyDraft = (): Draft => ({ name: "", values: {}, rows: [] });

/** The draft of a connection being edited: the plain fields filled in, the secrets empty (held, never shown). */
export function draftOf(existing: { name: string; fields: Readonly<Record<string, string>>; secretNames: readonly string[] }, type: ConnectionType): Draft {
  if (type.free && type.name === "variables") {
    const plain = Object.entries(existing.fields).map(([key, value]): VariableRow => ({ key, value, secret: false, stored: false }));
    const secret = existing.secretNames.map((key): VariableRow => ({ key, value: "", secret: true, stored: true }));
    return { name: existing.name, values: {}, rows: [...plain, ...secret].sort((a, b) => a.key.localeCompare(b.key)) };
  }
  return { name: existing.name, values: { ...existing.fields }, rows: [] };
}

export type Submission = { ok: true; fields: Record<string, string>; secrets: Record<string, string> } | { ok: false; issues: FieldIssue[] };

/**
 * What the draft sends. A field left empty is not sent (an optional field the person did not fill); a secret left empty on an
 * edit is kept as it is. The checks are the operation's: the name (when creating), the plain fields, and the secrets, all of
 * them required on the first write.
 */
export function submission(type: ConnectionType, draft: Draft, mode: "create" | "edit"): Submission {
  const form = formModel(type);
  const fields: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  const issues: FieldIssue[] = mode === "create" ? nameIssues(draft.name.trim()) : [];

  if (form.free === "variables") {
    const seen = new Set<string>();
    for (const row of draft.rows) {
      const key = row.key.trim();
      if (key === "") continue;
      if (seen.has(key)) {
        issues.push({ field: key, message: `${key} is listed twice.` });
        continue;
      }
      seen.add(key);
      if (row.secret) {
        if (row.value !== "") secrets[key] = row.value;
        else if (!row.stored) issues.push({ field: key, message: `${key} needs a value.` });
      } else if (row.value !== "") fields[key] = row.value;
      else issues.push({ field: key, message: `${key} needs a value.` });
    }
    if (seen.size === 0) issues.push({ field: "", message: "Add at least one variable." });
  } else {
    const values = type.name === "s3" ? withS3Address(draft.values) : draft.values;
    for (const f of form.fields) {
      const value = (values[f.name] ?? "").trim();
      if (value === "") continue;
      (f.secret ? secrets : fields)[f.name] = f.secret ? (values[f.name] ?? "") : value;
    }
  }

  issues.push(...validateFields(type, fields), ...validateSecrets(type, secrets, mode === "create" && form.free !== "variables"));
  return issues.length > 0 ? { ok: false, issues } : { ok: true, fields, secrets };
}

/** The issues as one message per field, for the form to show under each; the ones about the whole input are under "". */
export function messagesByField(issues: readonly FieldIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) out[i.field] ??= i.message;
  return out;
}

/** The issues of an operation's refusal (agent `issues`, paths = field names) as the same map. */
export function messagesOfRefusal(issues: readonly { path: string; message: string }[]): Record<string, string> {
  return messagesByField(issues.map((i) => ({ field: i.path, message: i.message })));
}
