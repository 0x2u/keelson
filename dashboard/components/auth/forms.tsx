"use client";

import { browserSupportsWebAuthn, startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { EyeIcon, EyeOffIcon, FingerprintIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useState, type ReactNode } from "react";
import { login, verifySecondFactor, type LoginState } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Field, Input, TextField, describeField } from "@/components/ui/form";
import { returnPath } from "@/lib/return-path";

/** A password input with show/hide. Controlled: the form keeps the value. */
export function PasswordField({
  id,
  name,
  label,
  hint,
  error,
  value,
  onChange,
  autoComplete,
  autoFocus,
}: {
  id: string;
  name: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  autoFocus?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <div className="relative">
        <Input
          name={name}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          spellCheck={false}
          className="h-10 pr-10"
          {...describeField(id, Boolean(hint), error)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="absolute top-1/2 right-1.5 -translate-y-1/2"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
        >
          {visible ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
      </div>
    </Field>
  );
}

function Or() {
  return (
    <div className="flex items-center gap-3 text-xs text-faint">
      <span className="h-px flex-1 bg-line" />
      or
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

/** `named`: the dashboard has more accounts than its owner's, so the form asks whose password this is. */
export function LoginForm({ showPasskey, named, user: known = "", sso = null }: { showPasskey: boolean; named: boolean; user?: string; sso?: { name: string; only: boolean } | null }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(login, {});
  const [user, setUser] = useState(known);
  const [password, setPassword] = useState("");
  const [missing, setMissing] = useState(false);
  return (
    <div className="grid gap-5">
      {sso && (
        <>
          {/* A plain link: the answer is a redirect to another site. */}
          <Button asChild variant={sso.only ? "primary" : "secondary"} size="lg" className="w-full">
            <a href="/api/auth/sso/start">Continue with {sso.name}</a>
          </Button>
          <Or />
        </>
      )}
      <form
        action={action}
        noValidate
        className="grid gap-5"
        onSubmit={(event) => {
          // No browser bubble: an empty password is said next to the field instead of being sent.
          if (password === "") {
            event.preventDefault();
            setMissing(true);
          }
        }}
      >
        {named && (
          <TextField
            id="login"
            name="login"
            label="Username"
            hint="Leave it empty for the owner's account."
            value={user}
            onChange={(e) => setUser(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={known === "" && !sso}
          />
        )}
        <PasswordField
          id="password"
          name="password"
          label={sso?.only ? "Owner's password" : "Password"}
          error={missing && password === "" ? "Enter your password" : state.error}
          value={password}
          onChange={(next) => {
            setPassword(next);
            setMissing(false);
          }}
          autoComplete="current-password"
          autoFocus={(!named || known !== "") && !sso?.only}
        />
        <Button type="submit" variant={sso?.only ? "secondary" : "primary"} size="lg" loading={pending} className="w-full">
          Sign in
        </Button>
      </form>
      {showPasskey && (
        <>
          <Or />
          <PasskeyLoginButton />
        </>
      )}
    </div>
  );
}

export function SecondFactorForm({ showPasskey }: { showPasskey: boolean }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(verifySecondFactor, {});
  const [code, setCode] = useState("");
  const [missing, setMissing] = useState(false);
  return (
    <div className="grid gap-5">
      <form
        action={action}
        noValidate
        className="grid gap-5"
        onSubmit={(event) => {
          if (code.trim() === "") {
            event.preventDefault();
            setMissing(true);
          }
        }}
      >
        <TextField
          id="code"
          name="code"
          label="Verification code"
          hint="This step stays valid for 5 minutes. After that, sign in again."
          error={missing && code.trim() === "" ? "Enter a verification code or a recovery code" : state.error}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setMissing(false);
          }}
          inputMode="text"
          autoComplete="one-time-code"
          autoCapitalize="none"
          autoCorrect="off"
          autoFocus
          mono
          inputClassName="h-10 text-base tracking-[0.2em]"
        />
        <Button type="submit" variant="primary" size="lg" loading={pending} className="w-full">
          Verify
        </Button>
      </form>
      {showPasskey && (
        <>
          <Or />
          <PasskeyLoginButton />
        </>
      )}
      <Link href="/login" className="text-center text-[13px] text-muted hover:text-fg">
        Back to sign in
      </Link>
    </div>
  );
}

async function postJson(url: string, body?: unknown): Promise<unknown> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // not JSON: the generic message below
  }
  if (!res.ok) {
    const message = typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error : "The server could not complete the passkey sign-in.";
    throw new Error(message);
  }
  return data;
}

export function PasskeyLoginButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signIn() {
    setError(null);
    if (!browserSupportsWebAuthn()) {
      setError("This browser does not support passkeys. Use your password instead.");
      return;
    }
    setPending(true);
    try {
      const optionsJSON = (await postJson("/api/auth/passkey/login/options")) as PublicKeyCredentialRequestOptionsJSON;
      const response = await startAuthentication({ optionsJSON });
      const verified = (await postJson("/api/auth/passkey/login/verify", { response })) as { next?: string };
      // The session cookie is set: go to the page that was asked for and render with it.
      router.replace(returnPath(verified.next));
      router.refresh();
      return;
    } catch (err) {
      if (err instanceof Error && err.name === "NotAllowedError") {
        // cancelled or timed out: back to idle
      } else if (err instanceof Error && err.message) setError(err.message);
      else setError("Passkey sign-in failed. Try again or use your password.");
    }
    setPending(false);
  }
  return (
    <div className="grid gap-2">
      <Button type="button" size="lg" className="w-full" onClick={signIn} loading={pending}>
        <FingerprintIcon />
        {pending ? "Waiting for your passkey…" : "Sign in with a passkey"}
      </Button>
      {error && (
        <p role="alert" className="text-[13px] font-medium text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}
