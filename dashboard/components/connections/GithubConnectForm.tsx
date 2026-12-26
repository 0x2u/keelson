"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { startGithubConnectAction, type ConnectState } from "@/app/github-connect-actions";
import { GithubMark } from "@/components/connections/parts";
import { Disclosure } from "@/components/ui/disclosure";
import { ActionError } from "@/components/kit/actions";
import { PublicUrlHelp } from "@/components/repository/PublicUrlHelp";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { Field, Segmented, TextField } from "@/components/ui/form";

/**
 * Starts "Connect GitHub": the name of the App (editable, GitHub's names are unique), whose account it belongs to, and
 * the button. The server action answers with the manifest and the one-time address to post it to; the form that does
 * so submits itself, so GitHub's own page opens in this tab. When an App already exists, creating another replaces it
 * and the form also asks for the explicit confirmation and the password.
 */
export function GithubConnectForm({ replacing, disabledReason }: { replacing: boolean; disabledReason: string | null }) {
  const [state, action, pending] = useActionState<ConnectState, FormData>(startGithubConnectAction, {});
  const [account, setAccount] = useState<"user" | "org">("user");
  const id = useId();
  const post = useRef<HTMLFormElement>(null);
  const posted = useRef<string | null>(null);

  useEffect(() => {
    if (state.start && posted.current !== state.start.action) {
      posted.current = state.start.action;
      post.current?.submit();
    }
  }, [state]);

  if (disabledReason) {
    return (
      <Callout tone="warning" title="GitHub cannot be connected yet">
        <PublicUrlHelp
          why={
            <>
              GitHub can only call this dashboard back over https, and this dashboard has no https address: <Code>KEELSON_PUBLIC_URL</Code> is not set to one.
            </>
          }
          without={
            <>
              This step is optional. To deploy without GitHub, create a project <Link href="/projects/new?door=image">from an image</Link>.
            </>
          }
        />
      </Callout>
    );
  }

  return (
    <>
      <form action={action} noValidate className="grid gap-5">
        <Disclosure variant="inline" summary="Options: name and owner of the App" contentClassName="grid gap-4 pt-4 pl-5.5">
          <TextField
            id={`${id}-name`}
            name="name"
            label="Name of the GitHub App"
            hint="Leave it empty for a generated name: names are unique across GitHub."
            placeholder="Keelson, plus a short random suffix"
            maxLength={34}
            autoComplete="off"
            className="max-w-sm"
          />
          <Field id={`${id}-account`} label="Create it under" group>
            <input type="hidden" name="account" value={account} />
            <Segmented
              label="Create it under"
              value={account}
              onChange={setAccount}
              options={[
                { value: "user", label: "My GitHub account" },
                { value: "org", label: "An organization" },
              ]}
              className="w-fit"
            />
          </Field>
          {account === "org" && <TextField id={`${id}-org`} name="org" label="Organization login" placeholder="my-company" autoComplete="off" mono className="max-w-xs" />}
        </Disclosure>

        {replacing && (
          <div className="grid gap-4 rounded-xl bg-warning-soft p-4 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--warning)_30%,transparent)]">
            <div className="text-[13px] leading-5">
              <p className="font-semibold text-fg">This replaces the current GitHub App</p>
              <p className="mt-0.5 text-muted">
                The old App&apos;s webhooks stop being believed the moment the new one is saved: deployments from its pushes stop until the new App is installed on the same
                repositories.
              </p>
            </div>
            <label className="flex items-start gap-2.5 text-[13px] font-medium text-fg">
              <input type="checkbox" name="confirmReplace" className="mt-0.5 size-4 accent-[var(--accent)]" required />
              Replace the current App and its webhook secret
            </label>
            <TextField id={`${id}-password`} name="password" label="Current password" type="password" autoComplete="current-password" className="max-w-xs" />
          </div>
        )}

        <ActionError error={state.error} />

        <div>
          <Button type="submit" variant="primary" loading={pending || state.start !== undefined}>
            {!pending && state.start === undefined && <GithubMark />}
            {state.start ? "Opening GitHub…" : "Connect GitHub"}
          </Button>
        </div>
      </form>
      {state.start && (
        <form ref={post} method="post" action={state.start.action} className="hidden">
          <input type="hidden" name="manifest" value={state.start.manifest} />
        </form>
      )}
    </>
  );
}
