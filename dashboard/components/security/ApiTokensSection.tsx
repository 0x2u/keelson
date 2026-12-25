"use client";

import { CopyIcon, KeyRoundIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState, useTransition, type FormEvent } from "react";
import { toast } from "sonner";
import { createApiTokenAction, revokeApiTokenAction, type ApiTokenState, type CreatedToken } from "@/app/api-token-actions";
import { PasswordField } from "@/components/auth/forms";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { copyWithToast } from "@/components/security/RecoveryCodesDialog";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Code, CodeBlock, CopyField } from "@/components/ui/code";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { Checkbox, CheckboxField, ChoiceCards, Field, Segmented, TextField } from "@/components/ui/form";
import { Tooltip } from "@/components/ui/overlay";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { DEFAULT_EXPIRY_DAYS, MAX_EXPIRY_DAYS, NAME_MAX, SCOPES, SCOPE_HELP, SCOPE_LABEL, type ApiScope, type TokenStatus } from "@/lib/api-tokens-core";
import { mcpConfig } from "@/lib/mcp-config";
import { toastCopy } from "@/lib/toast-core";

export interface ApiTokenView {
  id: string;
  name: string;
  prefix: string;
  scope: ApiScope;
  servers: string[] | null;
  projects: string[] | null;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
  lastUsedIp: string | null;
  revokedAt: number | null;
  /** Worked out on the server: the clock of a render is not a stable input. */
  status: TokenStatus;
}

export interface ServerOption {
  id: string;
  name: string;
}

const STATUS = {
  active: { label: "Active", tone: "success" },
  expired: { label: "Expired", tone: "muted" },
  revoked: { label: "Revoked", tone: "danger" },
} as const;

/** The more a scope may do, the louder its badge. */
const SCOPE_TONE = { read: "info", deploy: "warning", config: "danger" } as const;

/** What each scope is called in the short form of a badge and a choice. */
const SCOPE_SHORT: Record<ApiScope, string> = { read: "read", deploy: "deploy", config: "config" };

export function ApiTokensSection({ tokens, servers, projects, origin }: { tokens: ApiTokenView[]; servers: ServerOption[]; projects: string[]; origin: string | null }) {
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const names = new Map(servers.map((s) => [s.id, s.name]));

  return (
    <Card>
      <CardHeader
        title="API tokens"
        description="A token is shown once, expires, and can be limited to some servers and projects. It can never manage tokens, restore a database or read a secret."
        actions={<CreateTokenDialog servers={servers} projects={projects} onCreated={setCreated} />}
      />
      {tokens.length === 0 ? (
        <div className="border-t">
          <EmptyState
            icon={<KeyRoundIcon />}
            title="No API token yet"
            description={
              <>
                Create one to call the REST API under <Code>/api/v1</Code> or to connect the MCP server.
              </>
            }
          />
        </div>
      ) : (
        <div className="border-t">
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH>Scope</TH>
                <TH>Servers</TH>
                <TH>Created</TH>
                <TH>Expires</TH>
                <TH>Last used</TH>
                <TH>Status</TH>
                <TH className="text-right">
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {tokens.map((t) => {
                const status = STATUS[t.status];
                return (
                  <TR key={t.id} data-token={t.id} data-status={t.status} className={t.status === "active" ? undefined : "text-muted"}>
                    <TD>
                      <div className="font-medium whitespace-nowrap text-fg">{t.name}</div>
                      <div className="font-mono text-xs text-faint">{t.prefix}…</div>
                    </TD>
                    <TD>
                      <Tooltip content={SCOPE_HELP[t.scope]}>
                        <span tabIndex={0} className="inline-flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={`Scope: ${SCOPE_LABEL[t.scope]}`}>
                          <Badge tone={SCOPE_TONE[t.scope]} className="font-mono">
                            {SCOPE_SHORT[t.scope]}
                          </Badge>
                        </span>
                      </Tooltip>
                    </TD>
                    <TD className="max-w-56 text-muted">
                      {t.servers === null ? (
                        "All servers"
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {t.servers.map((id) => (
                            <Badge key={id} tone="outline" className="font-mono">
                              {names.get(id) ?? "removed server"}
                            </Badge>
                          ))}
                        </span>
                      )}
                      {t.projects !== null && <span className="mt-1 block text-xs">Only {t.projects.join(", ")}</span>}
                    </TD>
                    <TD className="whitespace-nowrap text-muted">
                      <RelativeTime at={t.createdAt} />
                    </TD>
                    <TD className="whitespace-nowrap text-muted">
                      {t.revokedAt === null ? (
                        <RelativeTime at={t.expiresAt} future={t.status === "active"} />
                      ) : (
                        // Revoking ends the token now: its expiry is then that moment, which is not "expires just now".
                        <>
                          Revoked <RelativeTime at={t.revokedAt} />
                        </>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap text-muted">
                      {t.lastUsedAt === null ? (
                        "Never"
                      ) : (
                        <>
                          <RelativeTime at={t.lastUsedAt} />
                          {t.lastUsedIp && t.lastUsedIp !== "local" && <span className="block font-mono text-xs text-faint">{t.lastUsedIp}</span>}
                        </>
                      )}
                    </TD>
                    <TD>
                      <StatusBadge view={status} />
                    </TD>
                    <TD className="text-right">{t.revokedAt === null && <RevokeButton token={t} />}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </div>
      )}
      <TokenCreatedDialog created={created} origin={origin} onDone={() => setCreated(null)} />
    </Card>
  );
}

function RevokeButton({ token }: { token: ApiTokenView }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  function revoke() {
    setError(null);
    start(async () => {
      try {
        await revokeApiTokenAction(token.id);
        setOpen(false);
        toast.success(toastCopy.revoked(`token ${token.name}`));
      } catch {
        setError("Reload the page and try again.");
      }
    });
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
      trigger={
        <Button variant="danger-ghost" size="xs" aria-label={`Revoke token ${token.name}`}>
          Revoke
        </Button>
      }
      title={<>Revoke &ldquo;{token.name}&rdquo;?</>}
      description="Every call made with this token fails from now on. This cannot be undone: create a new token to restore access."
      confirmLabel="Revoke token"
      destructive
      typeToConfirm={token.name}
      pending={pending}
      error={error}
      onConfirm={revoke}
    />
  );
}

function CreateTokenDialog({ servers, projects, onCreated }: { servers: ServerOption[]; projects: string[]; onCreated: (c: CreatedToken) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>
        <PlusIcon /> Create a token
      </Button>
      <DialogContent size="lg">
        {open && (
          <CreateForm
            servers={servers}
            projects={projects}
            onCreated={(c) => {
              setOpen(false);
              onCreated(c);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

type Problems = { name?: string; days?: string; password?: string; servers?: string; projects?: string };

function CreateForm({ servers, projects, onCreated }: { servers: ServerOption[]; projects: string[]; onCreated: (c: CreatedToken) => void }) {
  const id = useId();
  // Every field is controlled and the form is sent by hand: a form action would reset the fields when it returns, and a
  // refused password must not cost what was typed.
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiScope>("read");
  const [limited, setLimited] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [only, setOnly] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  // A token that edits configuration is not held to a project: its files reach further.
  const perProject = only && scope !== "config";
  const [days, setDays] = useState(String(DEFAULT_EXPIRY_DAYS));
  const [password, setPassword] = useState("");
  const [state, setState] = useState<ApiTokenState>({});
  const [pending, start] = useTransition();
  const [local, setLocal] = useState<Problems>({});

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // All the missing fields are reported at once, next to each field.
    const problems: Problems = {};
    if (name.trim() === "") problems.name = "Enter a name";
    const parsed = Number(days);
    if (days.trim() === "" || !Number.isInteger(parsed) || parsed < 1 || parsed > MAX_EXPIRY_DAYS) problems.days = `Enter a whole number of days between 1 and ${MAX_EXPIRY_DAYS}`;
    if (limited && chosen.length === 0) problems.servers = "Choose at least one server, or let the token use all of them";
    if (perProject && picked.length === 0) problems.projects = "Choose at least one project, or let the token use all of them";
    if (password === "") problems.password = "Enter your password";
    setLocal(problems);
    if (Object.keys(problems).length > 0) return;
    const form = new FormData();
    form.set("name", name);
    form.set("scope", scope);
    form.set("limit", limited ? "some" : "all");
    if (limited) for (const s of chosen) form.append("server", s);
    form.set("limit-projects", perProject ? "some" : "all");
    if (perProject) for (const p of picked) form.append("project", p);
    form.set("days", days);
    form.set("password", password);
    start(async () => {
      const next = await createApiTokenAction({}, form);
      setState(next);
      setPassword("");
      if (next.created) onCreated(next.created);
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogHeader title="Create an API token" description="The token is shown once, right after you confirm with your password." />
      <DialogBody className="grid gap-5">
        <TextField id={`${id}-name`} name="name" label="Name" error={local.name} value={name} onChange={(e) => setName(e.target.value)} maxLength={NAME_MAX} placeholder="ci, claude-desktop…" autoFocus />

        <Field id={`${id}-scope`} label="Scope" group>
          <ChoiceCards
            label="Scope"
            value={scope}
            onChange={setScope}
            className="sm:grid-cols-1"
            options={SCOPES.map((value) => ({ value, title: SCOPE_LABEL[value], description: SCOPE_HELP[value].replace(/^[^:]+: /, "") }))}
          />
          {scope !== "read" && (
            <Callout tone="warning" icon={<TriangleAlertIcon />} role="status">
              Anyone holding this token can change what runs on the servers below{scope === "config" ? ", including their configuration and secrets" : ""}. Give it only to something you trust, and keep it short-lived.
            </Callout>
          )}
        </Field>

        <Field id={`${id}-servers`} label="Servers" group error={local.servers}>
          <Segmented
            label="Servers"
            value={limited ? "some" : "all"}
            onChange={(v) => setLimited(v === "some")}
            options={[
              { value: "all", label: "All servers" },
              { value: "some", label: "Only these" },
            ]}
            className="justify-self-start"
          />
          {limited ? (
            <PickList options={servers.map((s) => ({ value: s.id, label: s.name }))} chosen={chosen} onChange={setChosen} empty="No server yet." />
          ) : (
            <p className="text-xs text-muted">Including servers added later.</p>
          )}
        </Field>

        <Field id={`${id}-projects`} label="Projects" group error={local.projects}>
          <Segmented
            label="Projects"
            value={perProject ? "some" : "all"}
            onChange={(v) => setOnly(v === "some")}
            options={[
              { value: "all", label: "All projects" },
              { value: "some", label: "Only these", disabled: scope === "config" },
            ]}
            className="justify-self-start"
          />
          {perProject ? (
            <>
              <PickList options={projects.map((p) => ({ value: p, label: p }))} chosen={picked} onChange={setPicked} empty="No project yet." />
              <p className="text-xs text-muted">The token sees and deploys these projects and nothing else: not the server, its other containers or its settings.</p>
            </>
          ) : (
            <p className="text-xs text-muted">{scope === "config" ? "A token that edits configuration cannot be limited to a project." : "A CI job needs only its own."}</p>
          )}
        </Field>

        <TextField
          id={`${id}-days`}
          name="days"
          type="number"
          min={1}
          max={MAX_EXPIRY_DAYS}
          step={1}
          label="Expires after (days)"
          hint={`Between 1 and ${MAX_EXPIRY_DAYS}. A token cannot be extended: create a new one.`}
          error={local.days}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          inputClassName="w-32 tabular"
        />

        <div className="grid gap-2">
          <PasswordField id={`${id}-password`} name="password" label="Current password" error={local.password ?? state.error} value={password} onChange={setPassword} autoComplete="current-password" />
          <StepUpAction error={state.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={pending}>
          Create token
        </Button>
      </DialogFooter>
    </form>
  );
}

function PickList({ options, chosen, onChange, empty }: { options: { value: string; label: string }[]; chosen: string[]; onChange: (next: string[]) => void; empty: string }) {
  if (options.length === 0) return <p className="text-[13px] text-muted">{empty}</p>;
  return (
    <ul className="grid gap-1 rounded-lg bg-sunken p-2 shadow-[inset_0_0_0_1px_var(--line)] sm:grid-cols-2">
      {options.map((o) => (
        <li key={o.value}>
          <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-raised">
            <Checkbox checked={chosen.includes(o.value)} onCheckedChange={(next) => onChange(next === true ? [...chosen, o.value] : chosen.filter((x) => x !== o.value))} aria-label={o.label} />
            <span className="font-mono">{o.label}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** Shows the token exactly once. It cannot be dismissed until the operator confirms they saved it: closing loses it for good. */
function TokenCreatedDialog({ created, origin, onDone }: { created: CreatedToken | null; origin: string | null; onDone: () => void }) {
  return (
    <Dialog open={created !== null}>
      <DialogContent
        size="lg"
        hideClose
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        {created && <CreatedBody created={created} origin={origin} onDone={onDone} />}
      </DialogContent>
    </Dialog>
  );
}

/** The token, the MCP block that uses it, and the confirmation that closes. Exported for tests: use ApiTokensSection. */
export function CreatedBody({ created, origin, onDone }: { created: CreatedToken; origin: string | null; onDone: () => void }) {
  const id = useId();
  const [saved, setSaved] = useState(false);
  const config = mcpConfig(origin ?? "https://<your dashboard>", created.token);

  return (
    <>
      <DialogHeader
        title={<>Token &ldquo;{created.name}&rdquo; created</>}
        description={
          <>
            Copy it now. It is shown once and cannot be recovered: only a fingerprint is stored here. It expires <RelativeTime at={created.expiresAt} future />.
          </>
        }
      />
      <DialogBody className="grid gap-5">
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] font-medium text-fg">Token</p>
            <Button type="button" size="xs" onClick={() => void copyWithToast(created.token, toastCopy.copied("token"))}>
              <CopyIcon /> Copy
            </Button>
          </div>
          <CopyField value={created.token} label="token" className="h-10" />
        </div>
        <div className="grid gap-2">
          <p className="text-[13px] font-medium text-fg">MCP client configuration</p>
          <CodeBlock value={config} label="configuration" title="claude_desktop_config.json" />
          <p className="text-xs text-muted">
            Replace <Code>/path/to/keelson</Code> with where you built the MCP server (<Code>cd mcp &amp;&amp; pnpm install &amp;&amp; pnpm build</Code>).
          </p>
        </div>
        <CheckboxField id={`${id}-saved`} label="I saved this token" checked={saved} onCheckedChange={(next) => setSaved(next === true)} />
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="primary" disabled={!saved} onClick={onDone}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}
