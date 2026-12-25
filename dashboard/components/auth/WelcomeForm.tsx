"use client";

import { useActionState, useEffect, useState } from "react";
import { setPasswordAction, type WelcomeState } from "@/app/welcome/actions";
import { PasswordField } from "@/components/auth/forms";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { passwordError } from "@/lib/accounts-core";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-rules";

export function WelcomeForm() {
  const [state, action, pending] = useActionState<WelcomeState, FormData>(setPasswordAction, {});
  // The link carries its token after the "#": it reaches no server log, and is taken out of the address bar. Undefined until it was looked for.
  const [token, setToken] = useState<string | null>();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => {
    const found = new URLSearchParams(window.location.hash.slice(1)).get("token");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the hash only exists in the browser: it cannot be read during the server render
    setToken(found);
    if (found) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  if (token === null) {
    return (
      <Callout tone="warning" title="This address is not complete">
        Open the whole link you were given: it ends with a long code. Reloading the page loses it, so open the link again.
      </Callout>
    );
  }
  const local = passwordError(password, confirm);
  return (
    <form
      action={action}
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        if (local) {
          event.preventDefault();
          setSubmitted(true);
        }
      }}
    >
      {state.error && (
        <Callout tone="danger" title="The password was not set">
          {state.error}
        </Callout>
      )}
      <input type="hidden" name="token" value={token ?? ""} />
      <PasswordField id="password" name="password" label="Password" hint={`At least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words are easier to remember, and stronger, than a short mix of symbols.`} error={(submitted ? local?.password : undefined) ?? state.password} value={password} onChange={setPassword} autoComplete="new-password" autoFocus />
      <PasswordField id="confirm" name="confirm" label="Repeat the password" error={(submitted ? local?.confirm : undefined) ?? state.confirm} value={confirm} onChange={setConfirm} autoComplete="new-password" />
      <Button type="submit" variant="primary" size="lg" loading={pending} disabled={!token} className="w-full">
        Set the password
      </Button>
    </form>
  );
}
