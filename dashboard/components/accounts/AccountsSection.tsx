"use client";

import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useId, useState, useTransition, type FormEvent } from "react";
import { toast } from "sonner";
import { clearFactorsAction, createAccountAction, deleteAccountAction, disableAccountAction, enableAccountAction, issueLinkAction, updateAccountAction, type AccountState } from "@/app/account-actions";
import { PasswordField } from "@/components/auth/forms";
import { ActionError, ConfirmDialog } from "@/components/kit/actions";
import { PickList } from "@/components/security/PickList";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { CopyField } from "@/components/ui/code";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { ChoiceCards, Field, Segmented, TextField } from "@/components/ui/form";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Tooltip } from "@/components/ui/overlay";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { OWNER, ROLES, ROLE_DETAILS, ROLE_LABELS, checkAccount, type Account, type AccountErrors, type AccountInput, type Role } from "@/lib/accounts-core";
import type { StatusView } from "@/lib/status-core";

export interface AccountView extends Account {
  secondFactor: boolean;
  /** When its password link stops working; null when it has none. */
  linkUntil: number | null;
}

type Link = NonNullable<AccountState["link"]>;

const ROLE_TONE: Record<Role, "muted" | "info" | "accent"> = { read: "muted", deploy: "info", admin: "accent" };

/** The identity provider accounts sign in with, when there is one. */
type Sso = { name: string; only: boolean } | null;

function statusOf(a: AccountView, sso: Sso): StatusView {
  if (a.disabledAt !== null) return { tone: "muted", label: "Disabled" };
  if ((a.hasPassword && !sso?.only) || a.id === OWNER || (a.sso && sso)) return { tone: "success", label: "Active" };
  if (sso?.only || (sso && a.email)) return a.email ? { tone: "info", label: "Never signed in" } : { tone: "warning", label: "No address" };
  return a.linkUntil === null ? { tone: "warning", label: "Link expired" } : { tone: "info", label: "Invited" };
}

/** Who signs in here: the owner first, each with its role, the projects it is held to and how it is protected. */
export function AccountsSection({ accounts, projects, me, sso }: { accounts: AccountView[]; projects: string[]; me: string; sso: Sso }) {
  const [editing, setEditing] = useState<AccountView | "new" | null>(null);
  const [link, setLink] = useState<Link | null>(null);
  return (
    <Card>
      <CardHeader
        title="Accounts"
        description="Each person has their own sign-in, second factor and notifications. The logs name who did what."
        actions={
          <Button variant="primary" size="sm" onClick={() => setEditing("new")}>
            <PlusIcon /> Add an account
          </Button>
        }
      />
      <div className="border-t">
        <Table>
          <THead>
            <TR>
              <TH>Name</TH>
              <TH>Role</TH>
              <TH>Projects</TH>
              <TH>Second factor</TH>
              <TH>Last sign-in</TH>
              <TH>Status</TH>
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {accounts.map((a) => (
              <TR key={a.id} data-account={a.login} className={a.disabledAt === null ? undefined : "text-muted"}>
                <TD>
                  <div className="font-medium text-fg">
                    {a.name}
                    {a.id === me && <span className="ml-1.5 font-normal text-faint">you</span>}
                  </div>
                  <div className="text-xs text-faint">
                    <span className="font-mono">{a.login}</span>
                    {a.email && <> · {a.email}</>}
                  </div>
                </TD>
                <TD>
                  <Tooltip content={ROLE_DETAILS[a.role]}>
                    <span tabIndex={0} className="inline-flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent">
                      <Badge tone={ROLE_TONE[a.role]}>{a.id === OWNER ? "Owner" : ROLE_LABELS[a.role]}</Badge>
                    </span>
                  </Tooltip>
                </TD>
                <TD className="max-w-56">
                  {a.projects === null ? <span className="text-muted">All</span> : <span className="line-clamp-2 font-mono text-xs [overflow-wrap:anywhere]">{a.projects.join(", ")}</span>}
                </TD>
                <TD>{a.secondFactor ? "On" : <span className={a.role === "admin" && a.disabledAt === null ? "text-warning-text" : "text-muted"}>Off</span>}</TD>
                <TD className="whitespace-nowrap">{a.lastLoginAt === null ? <span className="text-muted">Never</span> : <RelativeTime at={a.lastLoginAt} />}</TD>
                <TD>
                  <StatusBadge view={statusOf(a, sso)} />
                </TD>
                <TD className="text-right">{a.id !== OWNER && a.id !== me && <RowMenu account={a} onEdit={() => setEditing(a)} onLink={setLink} />}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent size="lg">
          {editing !== null && (
            <AccountForm
              account={editing === "new" ? null : editing}
              projects={projects}
              sso={sso}
              onDone={(made) => {
                setEditing(null);
                if (made) setLink(made);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={link !== null} onOpenChange={(open) => !open && setLink(null)}>
        <DialogContent>{link && <LinkBody link={link} />}</DialogContent>
      </Dialog>
    </Card>
  );
}

type Ask = "disable" | "enable" | "delete" | "factors" | "link";

function RowMenu({ account: a, onEdit, onLink }: { account: AccountView; onEdit: () => void; onLink: (link: Link) => void }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  function run(call: () => Promise<AccountState>, done: string, onOk?: (state: AccountState) => void) {
    setError(null);
    start(async () => {
      const state = await call();
      const refused = state.error ?? state.password;
      setPassword("");
      if (refused) {
        setError(refused);
        return;
      }
      setAsk(null);
      toast.success(done);
      onOk?.(state);
    });
  }
  const dialog = {
    onOpenChange: (open: boolean) => {
      if (open) return;
      setAsk(null);
      setError(null);
      setPassword("");
    },
    pending,
    error,
  };
  const linkName = a.hasPassword ? "New password link" : "New invitation link";
  const confirmation = <PasswordField id={`confirm-${a.id}`} name="password" label="Your password" value={password} onChange={setPassword} autoComplete="current-password" />;
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`Actions on ${a.login}`} disabled={pending}>
            <MoreHorizontalIcon />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={onEdit}>Edit</MenuItem>
          {a.disabledAt === null && <MenuItem onSelect={() => setAsk("link")}>{linkName}</MenuItem>}
          {a.secondFactor && <MenuItem onSelect={() => setAsk("factors")}>Remove second factor</MenuItem>}
          <MenuSeparator />
          {a.disabledAt === null ? <MenuItem onSelect={() => setAsk("disable")}>Disable</MenuItem> : <MenuItem onSelect={() => setAsk("enable")}>Enable</MenuItem>}
          <MenuItem tone="danger" onSelect={() => setAsk("delete")}>
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <ConfirmDialog
        {...dialog}
        open={ask === "factors"}
        title={`Remove the second factor of ${a.login}?`}
        description="Its authenticator, passkeys and recovery codes are removed and it is signed out everywhere. Its password alone lets it in until a new factor is set up: be sure of who is asking."
        confirmLabel="Remove second factor"
        destructive
        onConfirm={() => run(() => clearFactorsAction(a.id, password), "Second factor removed")}
      >
        {confirmation}
      </ConfirmDialog>
      <ConfirmDialog
        {...dialog}
        open={ask === "link"}
        title={`${linkName} for ${a.login}`}
        description={`Whoever opens it chooses the password of this account. ${a.hasPassword ? "The current one works until then." : "The link made before stops working."}`}
        confirmLabel="Make the link"
        onConfirm={() => run(() => issueLinkAction(a.id, password), "Link made", (s) => s.link && onLink(s.link))}
      >
        {confirmation}
      </ConfirmDialog>
      <ConfirmDialog
        {...dialog}
        open={ask === "disable"}
        title={`Disable ${a.login}?`}
        description="It is signed out everywhere at once and cannot sign in until it is enabled again. API tokens are not tied to an account: revoke the ones this person had."
        confirmLabel="Disable"
        destructive
        onConfirm={() => run(() => disableAccountAction(a.id), `${a.login} disabled`)}
      />
      <ConfirmDialog
        {...dialog}
        open={ask === "enable"}
        title={`Enable ${a.login}?`}
        description="It can sign in again, with the role, the projects and the second factor it had."
        confirmLabel="Enable"
        onConfirm={() => run(() => enableAccountAction(a.id, password), `${a.login} can sign in again`)}
      >
        {confirmation}
      </ConfirmDialog>
      <ConfirmDialog
        {...dialog}
        open={ask === "delete"}
        title={`Delete ${a.login}?`}
        description="It is signed out everywhere and its second factor is removed. What it did stays in the logs under its name. API tokens are not tied to an account: revoke the ones this person had."
        confirmLabel="Delete account"
        destructive
        typeToConfirm={a.login}
        onConfirm={() => run(() => deleteAccountAction(a.id), `${a.login} deleted`)}
      />
    </>
  );
}

function AccountForm({ account, projects, sso, onDone }: { account: AccountView | null; projects: string[]; sso: Sso; onDone: (link?: Link) => void }) {
  const id = useId();
  const [login, setLogin] = useState(account?.login ?? "");
  const [name, setName] = useState(account?.name ?? "");
  const [email, setEmail] = useState(account?.email ?? "");
  const [role, setRole] = useState<Role>(account?.role ?? "deploy");
  const [only, setOnly] = useState(account !== null && account.projects !== null);
  const [picked, setPicked] = useState<string[]>(account?.projects ?? []);
  const [errors, setErrors] = useState<AccountErrors>({});
  const [password, setPassword] = useState("");
  const [refused, setRefused] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const limited = only && role !== "admin";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input: AccountInput = { login, name, email, role, projects: limited ? picked : null };
    const checked = checkAccount(input);
    setErrors(checked.ok ? {} : checked.errors);
    setError(undefined);
    setRefused(password === "" ? "Enter your password" : undefined);
    if (!checked.ok || password === "") return;
    start(async () => {
      const state = await (account ? updateAccountAction(account.id, input, password) : createAccountAction(input, password));
      setErrors(state.errors ?? {});
      setError(state.error);
      setRefused(state.password);
      setPassword("");
      if (!state.ok) return;
      toast.success(account ? `${account.login} changed` : `Account ${checked.value.login} created`);
      onDone(state.link);
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogHeader title={account ? `Edit ${account.login}` : "Add an account"} description={account ? "Changes hold from the account's next request." : sso?.only ? `This person signs in with ${sso.name}: the email address is what finds the account.` : "You get a link to give to this person: they choose their password with it."} />
      <DialogBody className="grid gap-5">
        <div className="grid items-start gap-5 sm:grid-cols-2">
          <TextField id={`${id}-name`} label="Name" optional error={errors.name} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" autoFocus={account !== null} />
          {!account && <TextField id={`${id}-login`} label="Username" hint="What they sign in with. It cannot be changed later." error={errors.login} value={login} onChange={(e) => setLogin(e.target.value)} maxLength={40} autoComplete="off" autoCapitalize="none" autoFocus />}
        </div>
        <TextField id={`${id}-email`} label="Email" optional={!sso?.only} type="email" hint={sso ? `The address this person has at ${sso.name}: it is what finds the account.${account?.sso ? " Another one unties the identity it has there now." : ""}` : undefined} error={errors.email} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        <Field id={`${id}-role`} label="Role" group error={errors.role}>
          <ChoiceCards label="Role" value={role} onChange={setRole} columns={3} options={ROLES.map((r) => ({ value: r, title: ROLE_LABELS[r], description: ROLE_DETAILS[r] }))} />
        </Field>
        <Field id={`${id}-projects`} label="Projects" group error={errors.projects}>
          <Segmented
            label="Projects"
            value={limited ? "some" : "all"}
            onChange={(v) => setOnly(v === "some")}
            options={[
              { value: "all", label: "All projects" },
              { value: "some", label: "Only these", disabled: role === "admin" },
            ]}
            className="justify-self-start"
          />
          {limited ? (
            <>
              <PickList options={projects.map((p) => ({ value: p, label: p }))} chosen={picked} onChange={setPicked} empty="No project yet." />
              <p className="text-xs text-muted">Nothing else exists for this account: not the servers, nor the other projects.</p>
            </>
          ) : (
            <p className="text-xs text-muted">{role === "admin" ? "An admin sees everything." : "Every project, those added later included, and the state of the servers."}</p>
          )}
        </Field>
        <PasswordField id={`${id}-password`} name="password" label="Your password" hint="To confirm that it is you." error={refused} value={password} onChange={setPassword} autoComplete="current-password" />
        <ActionError error={error} />
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={pending}>
          {account ? "Save" : "Create account"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function LinkBody({ link }: { link: Link }) {
  return (
    <>
      <DialogHeader title={`Link for ${link.login}`} description="Whoever opens it chooses the password of this account. Give it to that person only. It works once, for three days, and is not shown again." />
      <DialogBody>
        <CopyField value={`${window.location.origin}/welcome#token=${link.token}`} label="link" className="h-10" />
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="primary">
            Done
          </Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
