"use client";

import { LinkIcon } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { completeSetupAction, type SetupState } from "@/app/setup/actions";
import { PasswordField } from "@/components/auth/forms";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/form";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-rules";
import { INSTALL_DIR, SETUP_TOKEN_COMMAND } from "@/lib/public-url-help-core";
import { setupErrors } from "@/lib/setup-core";

export function SetupForm() {
  const [state, action, pending] = useActionState<SetupState, FormData>(completeSetupAction, {});
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  // What the server said stands until that field is edited again.
  const [edited, setEdited] = useState<Partial<Record<"token" | "password" | "confirm", boolean>>>({});
  // The installer prints a link that carries the token after the "#": it never reaches a server or a log, and is taken out of the address bar.
  const [fromLink, setFromLink] = useState(false);
  useEffect(() => {
    const found = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (found) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the hash only exists in the browser: it cannot be read during the server render
      setToken(found);
      setFromLink(true);
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);

  const local = setupErrors({ token, password, confirm });
  // A field's own problem shows once the field has been typed in, or on every field after a send that was held back.
  const tokenError = (submitted ? local.token : undefined) ?? (edited.token ? undefined : state.errors?.token);
  const passwordError = (submitted || password !== "" ? local.password : undefined) ?? (edited.password ? undefined : state.errors?.password);
  const confirmError = (submitted || confirm !== "" ? local.confirm : undefined) ?? (edited.confirm ? undefined : state.errors?.confirm);

  return (
    <form
      action={(form) => {
        setEdited({});
        action(form);
      }}
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        // No native "required" bubbles: every problem is listed next to its field, and nothing is sent until there is none.
        if (Object.keys(local).length > 0) {
          event.preventDefault();
          setSubmitted(true);
        }
      }}
    >
      {state.error && (
        <Callout tone="danger" title="Setup not possible">
          {state.error}
        </Callout>
      )}
      {fromLink && !state.errors?.token ? (
        <>
          <input type="hidden" name="token" value={token} />
          <Callout tone="success" icon={<LinkIcon />} title="Setup token received">
            It came with the link you opened. Choose the admin password for this dashboard.
          </Callout>
        </>
      ) : (
        <TextField
          id="token"
          name="token"
          label="Setup token"
          hint={
            <>
              Printed in the container log each time the dashboard starts: the line that begins <Code>Keelson setup token</Code>. On the server, run <Code className="break-all">{SETUP_TOKEN_COMMAND}</Code> (in the folder the installer used, <Code>{INSTALL_DIR}</Code> by default).
            </>
          }
          error={tokenError}
          value={token}
          onChange={(e) => {
            setToken(e.target.value);
            setEdited((v) => ({ ...v, token: true }));
          }}
          autoFocus
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          mono
          inputClassName="h-10"
        />
      )}
      <PasswordField
        id="password"
        name="password"
        label="Admin password"
        hint={`At least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words are easier to remember than a short mix of symbols, and stronger.`}
        error={passwordError}
        value={password}
        onChange={(next) => {
          setPassword(next);
          setEdited((v) => ({ ...v, password: true }));
        }}
        autoComplete="new-password"
        autoFocus={fromLink}
      />
      <PasswordField
        id="confirm"
        name="confirm"
        label="Repeat the password"
        error={confirmError}
        value={confirm}
        onChange={(next) => {
          setConfirm(next);
          setEdited((v) => ({ ...v, confirm: true }));
        }}
        autoComplete="new-password"
      />
      <Button type="submit" variant="primary" size="lg" loading={pending} className="mt-1 w-full">
        Set up Keelson
      </Button>
    </form>
  );
}
