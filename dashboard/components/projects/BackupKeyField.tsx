import { MakeKeyButton } from "@/components/projects/MakeKeyButton";
import { TextField } from "@/components/ui/form";
import { AGE_RECIPIENT } from "@/lib/service-edit-core";

/** What is wrong with the key a backup is encrypted to, if anything. */
export const backupKeyError = (key: string): string | undefined => (AGE_RECIPIENT.test(key) ? undefined : "An age public key (age1…), as age-keygen prints it.");

/**
 * The key of a backup, asked for where the server has none of its own: a backup without one is refused by the agent.
 * `optional`: without a key, no backup is written.
 */
export function BackupKeyField({ id, value, onChange, error, optional = false }: { id: string; value: string; onChange: (key: string) => void; error?: string; optional?: boolean }) {
  return (
    <div className="grid gap-3">
      <TextField
        id={id}
        label="Encrypt to"
        hint="An age public key: only its secret key can read the backups. Make one here, or paste the one of age-keygen. The backups stay on this server until you add a destination."
        placeholder="age1…"
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
        error={error}
        autoComplete="off"
        required={!optional}
        optional={optional}
        mono
      />
      <MakeKeyButton onMade={onChange} />
    </div>
  );
}
