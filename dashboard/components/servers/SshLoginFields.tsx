"use client";

import type { FieldErrors, InstallValues } from "@/app/server-install-actions";
import { Field, Segmented, TextAreaField, TextField } from "@/components/ui/form";

type Login = Pick<InstallValues, "host" | "port" | "username" | "authKind" | "privateKey" | "passphrase" | "password" | "sudoPassword">;

/**
 * Where to log in and how: address, port, user, then a key or a password, and a sudo password for a user that is not root.
 * Shared by every flow that logs in over SSH once and keeps nothing; `purpose` completes "… is used for ___ and never stored".
 */
export function SshLoginFields({ values, errors, onChange, purpose }: { values: Login; errors: FieldErrors; onChange: (patch: Partial<Login>) => void; purpose: string }) {
  const isRoot = values.username.trim() === "root";
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-[1fr_7rem_10rem]">
        <TextField id="ssh-host" label="Address" value={values.host} onChange={(e) => onChange({ host: e.target.value })} error={errors.host} placeholder="203.0.113.10 or server.example.com" hint="What you type after ssh." mono />
        <TextField id="ssh-port" label="SSH port" inputMode="numeric" value={values.port} onChange={(e) => onChange({ port: e.target.value })} error={errors.port} mono />
        <TextField id="ssh-user" label="User" value={values.username} onChange={(e) => onChange({ username: e.target.value })} error={errors.username} hint={isRoot ? undefined : "Needs sudo."} mono />
      </div>
      <Field id="auth-kind" label="Sign in with" group>
        <Segmented
          label="Authentication"
          value={values.authKind}
          onChange={(v) => onChange({ authKind: v })}
          options={[
            { value: "key", label: "SSH key" },
            { value: "password", label: "Password" },
          ]}
        />
      </Field>
      {values.authKind === "key" ? (
        <>
          <TextAreaField
            id="ssh-key"
            label="Private key"
            value={values.privateKey}
            onChange={(e) => onChange({ privateKey: e.target.value })}
            rows={6}
            autoComplete="off"
            spellCheck={false}
            mono
            placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n…\n-----END OPENSSH PRIVATE KEY-----"}
            hint={`The whole private key file, for example ~/.ssh/id_ed25519. It is used for ${purpose} and never stored.`}
            error={errors.privateKey}
          />
          <TextField id="ssh-passphrase" label="Key passphrase" optional type="password" autoComplete="new-password" value={values.passphrase} onChange={(e) => onChange({ passphrase: e.target.value })} hint="Only if the key is protected by one." />
        </>
      ) : (
        <TextField id="ssh-password" label="Password" type="password" autoComplete="new-password" value={values.password} onChange={(e) => onChange({ password: e.target.value })} hint={`Used for ${purpose} and never stored.`} error={errors.password} />
      )}
      {!isRoot && <TextField id="sudo-password" label="sudo password" optional type="password" autoComplete="new-password" value={values.sudoPassword} onChange={(e) => onChange({ sudoPassword: e.target.value })} hint="Only if sudo asks for one. Not stored." />}
    </>
  );
}
