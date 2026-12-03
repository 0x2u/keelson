"use client";

import { SecretValueInput } from "@/components/config/FormParts";
import { Field } from "@/components/ui/form";

/**
 * The age secret key a backup action asks for. Write-only: the dialog that holds it clears it the moment its request is sent
 * and whenever it closes; it is never stored. Its problem shows once something was pasted, or once the form was sent.
 */
export function AgeKeyField({ id, value, onChange, problem, showError = false, disabled, what = "backup" }: { id: string; value: string; onChange: (value: string) => void; problem: string | undefined; /** Show the problem of an empty field too (the form was sent). */ showError?: boolean; disabled?: boolean; what?: "backup" | "backups" }) {
  const error = value !== "" || showError ? problem : undefined;
  return (
    <Field
      id={id}
      label="Age secret key"
      hint={`The key that matches a recipient of the ${what} (AGE-SECRET-KEY-1…), or the whole key file. It is sent once and forgotten.`}
      error={error}
    >
      <fieldset disabled={disabled} className="min-w-0">
        <SecretValueInput id={id} label="age secret key" value={value} onChange={onChange} stored={false} invalid={Boolean(error)} describedBy={error ? `${id}-hint ${id}-error` : `${id}-hint`} placeholder="AGE-SECRET-KEY-1…" />
      </fieldset>
    </Field>
  );
}
