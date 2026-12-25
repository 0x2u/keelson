"use client";

import { PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { saveRoutesAction } from "@/app/project-config-actions";
import { serverHasNoProxyAction } from "@/app/proxy-actions";
import { toastSaved } from "@/components/config/saved-toast";
import { Fold } from "@/components/servers/parts";
import { KeyValueField, keyValueRows, SaveProblems, StringListField, type KeyValueRow } from "@/components/config/FormParts";
import { ConfirmDialog, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { Field, SelectField, TextField } from "@/components/ui/form";
import { serverTabHref } from "@/lib/nav-core";
import { describeRouteOps, nameSecrets, newRouteDraft, passwordWrites, REDIRECT_CODES, routeDraft, routeErrors, routeOps, TARGET_KINDS, type RouteDraft, type TargetKind, type UserDraft } from "@/lib/routes-edit-core";
import { isMap, same, type Path, type Raw } from "@/lib/stage-edit-core";

/** A service a route can send traffic to, with its kind: only static and files services make an ordered list. */
export interface RoutableService {
  name: string;
  kind: string;
}

/** A list of routes of the file a new route can be added to. */
export interface RouteListChoice {
  path: Path;
  label: string;
}

interface Common {
  serverId: string;
  project: string;
  baseHash: string;
  services: readonly RoutableService[];
  /** The secrets the project declares: a new password gets a name none of them has. */
  declared: readonly string[];
  /** Whether the agent protects routes with a password; an older one refuses the key. */
  passwords: boolean;
}

/** The keys of a route the form edits; any other one (proxy, reserved ones) is kept as written, as is what of `access` it does not show. */
const KNOWN: Record<string, true> = { host: true, hosts: true, to: true, paths: true, headers: true, tls: true, redirect: true, upstream: true, access: true };

/** The parts of `access` and of `access.basic_auth` the form does not show. */
function keptAccess(access: unknown): string[] {
  if (!isMap(access)) return [];
  const basic = isMap(access.basic_auth) ? Object.keys(access.basic_auth).filter((k) => k !== "users").map((k) => `access.basic_auth.${k}`) : [];
  return [...Object.keys(access).filter((k) => k !== "allow" && k !== "basic_auth").map((k) => `access.${k}`), ...basic];
}
const DEFAULT = "default";
const FILES_KINDS: Record<string, true> = { static: true, files: true };

/** The pencil of a route of the file: its form, saved into the project's file at its place. */
export function EditRouteButton({ list, index, raw, ...common }: Common & { list: Path; index: number; raw: Raw }) {
  const [open, setOpen] = useState(false);
  const hosts = routeDraft(raw).hosts.join(", ");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`Edit the route of ${hosts}`} title="Edit">
          <PencilIcon />
        </Button>
      </DialogTrigger>
      <DialogContent size="lg">{open && <RouteDialog {...common} lists={[{ path: list, label: "" }]} index={index} raw={raw} onDone={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

/**
 * The button that adds a route, in one of the lists of the file (`lists`, the first chosen first). `service` fills the
 * target in; `defaultOpen` opens the form at once (the Live stage of a service that no route reaches yet).
 */
export function AddRouteButton({ lists, service, defaultOpen = false, ...common }: Common & { lists: readonly RouteListChoice[]; service?: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm">
          <PlusIcon />
          Add a route
        </Button>
      </DialogTrigger>
      <DialogContent size="lg">{open && <RouteDialog {...common} lists={lists} service={service} onDone={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

/** Removes a route from the file, once confirmed. */
export function RemoveRouteButton({ serverId, project, baseHash, list, index, hosts }: Pick<Common, "serverId" | "project" | "baseHash"> & { list: Path; index: number; hosts: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const save = useOpAction();
  const what = hosts.join(", ");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove the route of ${what}`} title="Remove">
          <Trash2Icon />
        </Button>
      }
      title={`Remove the route of ${what}?`}
      description="The proxy stops answering these hosts once the new version of the file is in force. The file keeps the older version in its history."
      confirmLabel="Remove the route"
      destructive
      pending={save.pending}
      error={save.error}
      onConfirm={() =>
        save.run(
          () => saveRoutesAction(serverId, project, baseHash, `remove ${what}`, [{ op: "delete", path: [...list, index] }]),
          (o) => {
            toastSaved(o, `Route of ${what} removed`);
            setOpen(false);
          },
        )
      }
    />
  );
}

function RouteDialog({ serverId, project, baseHash, services, declared, passwords, lists, index, raw, service, onDone }: Common & { lists: readonly RouteListChoice[]; index?: number; raw?: Raw; service?: string; onDone: () => void }) {
  const id = useId();
  const save = useOpAction();
  const [initial] = useState(() => (raw ? routeDraft(raw) : newRouteDraft(service)));
  const [d, setDraft] = useState<RouteDraft>(initial);
  const [headerRows, setHeaderRows] = useState<KeyValueRow[]>(() => keyValueRows(Object.fromEntries(initial.headers.map((h) => [h.key, h.value]))));
  const [listKey, setListKey] = useState(0);
  // A route on a server without a proxy is saved and served by nothing: the Proxy tab has the one click that changes that.
  const [noProxy, setNoProxy] = useState(false);
  useEffect(() => {
    let live = true;
    serverHasNoProxyAction(serverId).then((none) => live && setNoProxy(none), () => {});
    return () => {
      live = false;
    };
  }, [serverId]);
  const list = lists[listKey]?.path ?? ["routes"];
  const isNew = index === undefined;
  const errors = routeErrors(d);
  const touched = !same(initial, d);
  // The users added here get the name of the secret their password goes to; the file holds that name, never the value.
  const named = nameSecrets(d, declared);
  const ops = touched ? routeOps({ list, ...(isNew ? {} : { index }) }, raw, named) : [];
  const writes = passwordWrites(named);
  const changes = [...describeRouteOps(ops, list), ...named.users.filter((u) => u.password).map((u) => `Set the password of ${u.name.trim()}`)];
  const kept = raw ? [...Object.keys(raw).filter((k) => !KNOWN[k]), ...keptAccess(raw.access)] : [];
  // An ordered list holds static and files services only: a container answers alone (paths put one next to files).
  const fallbacks = d.to.length > 0 && d.to.every((n) => FILES_KINDS[services.find((s) => s.name === n)?.kind ?? ""] === true);
  const set = (patch: Partial<RouteDraft>) => setDraft({ ...d, ...patch });
  const hosts = d.hosts.filter((h) => h.trim()).join(", ");
  const submit = () =>
    save.run(
      () => saveRoutesAction(serverId, project, baseHash, isNew ? `add ${hosts}` : `edit ${hosts}`, ops, writes),
      (o) => {
        toastSaved(o, isNew ? `Route of ${hosts} added` : `Route of ${hosts} saved`);
        onDone();
      },
    );
  return (
    <>
      <DialogHeader title={isNew ? "Add a route" : `Route · ${initial.hosts.join(", ")}`} description={`The hosts the proxy answers to and where it sends them, as ${project}'s file writes it.`} />
      <DialogBody className="space-y-5">
        {noProxy && (
          <p data-testid="route-no-proxy" className="text-[13px] text-muted">
            This server has no proxy yet, so nothing serves a route. <Link href={serverTabHref(serverId, "proxy")} className="font-medium text-accent-text hover:underline">Enable the proxy</Link>.
          </p>
        )}
        {isNew && lists.length > 1 && (
          <SelectField
            id={`${id}-list`}
            label="Written in"
            hint="An environment with its own routes does not use the project's."
            value={String(listKey)}
            onValueChange={(v) => setListKey(Number(v))}
            options={lists.map((l, i) => ({ value: String(i), label: l.label }))}
          />
        )}
        <StringListField id={`${id}-hosts`} label="Hosts" help="Such as shop.example.com; *.example.com for every subdomain; {pr} in a preview's." values={d.hosts} onChange={(next) => set({ hosts: next })} placeholder="shop.example.com" addLabel="Add a host" error={touched ? errors.hosts : undefined} />
        <SelectField id={`${id}-target`} label="Sends the traffic to" value={d.target} onValueChange={(v) => set({ target: v as TargetKind })} options={TARGET_KINDS} />
        {d.target === "to" && (
          <div className="space-y-4">
            <Field id={`${id}-to`} label={fallbacks ? "Services, in order" : "Service"} hint={fallbacks ? "The first that has the file answers." : undefined} error={touched ? errors.to : undefined} group>
              <div className="grid gap-2">
                {(d.to.length > 0 ? d.to : [""]).map((name, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <SelectField
                      id={`${id}-to-${i}`}
                      label={<span className="sr-only">Service {i + 1}</span>}
                      value={name || undefined}
                      onValueChange={(v) => set({ to: (d.to.length > 0 ? d.to : [""]).map((n, j) => (j === i ? v : n)) })}
                      options={services.filter((s) => i === 0 || FILES_KINDS[s.kind] === true).map((s) => ({ value: s.name, label: s.name, hint: s.kind }))}
                      placeholder={services.length === 0 ? "The project has no service a route can reach" : "Choose…"}
                      className="min-w-0 flex-1"
                    />
                    {i > 0 && (
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove service ${i + 1}`} onClick={() => set({ to: d.to.filter((_, j) => j !== i) })}>
                        <XIcon />
                      </Button>
                    )}
                  </div>
                ))}
                {fallbacks && (
                  <div>
                    <Button type="button" size="sm" onClick={() => set({ to: [...d.to, ""] })}>
                      <PlusIcon />
                      Add a fallback
                    </Button>
                  </div>
                )}
              </div>
            </Field>
            <PathRules id={`${id}-paths`} paths={d.paths} error={touched ? errors.paths : undefined} onChange={(paths) => set({ paths })} />
          </div>
        )}
        {d.target === "redirect" && (
          <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <TextField id={`${id}-redirect`} label="To" placeholder="https://www.example.com" hint="The address visitors are sent to." value={d.redirectTo} onChange={(e) => set({ redirectTo: e.target.value })} error={touched ? errors.redirect : undefined} mono />
            <SelectField
              id={`${id}-code`}
              label="Code"
              value={d.redirectCode || DEFAULT}
              onValueChange={(v) => set({ redirectCode: v === DEFAULT ? "" : v })}
              options={[{ value: DEFAULT, label: "Default", hint: "308" }, ...REDIRECT_CODES.map((c) => ({ value: c, label: c, hint: c === "301" || c === "308" ? "permanent" : "temporary" }))]}
            />
          </div>
        )}
        {d.target === "upstream" && (
          <TextField
            id={`${id}-upstream`}
            label="Address"
            placeholder="http://127.0.0.1:3140"
            hint="Something the server reaches that is not a service of the project; a container's published port counts as that container."
            value={d.upstream}
            onChange={(e) => set({ upstream: e.target.value })}
            error={touched ? errors.upstream : undefined}
            mono
          />
        )}
        <KeyValueField
          id={`${id}-headers`}
          label="Response headers"
          noun="header"
          help="Set on every answer of the route, in place of the same header from the app."
          rows={headerRows}
          masked={false}
          onChange={(rows) => {
            setHeaderRows(rows);
            set({ headers: rows.filter((r) => !r.removed).map((r) => ({ key: r.key, value: r.value })) });
          }}
          keyPlaceholder="X-Frame-Options"
          addLabel="Add a header"
          error={touched ? errors.headers : undefined}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id={`${id}-certificate`}
            label="Certificate"
            optional
            placeholder="Automatic"
            hint="A certificate the server's file declares (platform.proxy.certificates), such as a Cloudflare origin certificate. Empty: the proxy gets one by itself."
            value={d.certificate}
            onChange={(e) => set({ certificate: e.target.value })}
            mono
          />
          <StringListField id={`${id}-allow`} label="Only from" help="IP addresses or ranges; empty: anyone." values={d.allow} onChange={(allow) => set({ allow })} placeholder="203.0.113.0/24" addLabel="Add an address" />
        </div>
        {(passwords || initial.users.length > 0) && <Users id={`${id}-users`} users={d.users} error={touched ? errors.users : undefined} onChange={(users) => set({ users })} />}
        {kept.length > 0 && <p className="text-xs text-muted">Kept as written: {kept.join(", ")}.</p>}
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </DialogBody>
      <DialogFooter className="justify-between">
        <p className="min-w-0 flex-1 truncate text-xs text-muted" title={changes.join("\n")}>
          {changes.length === 0 ? "No change yet." : changes.length === 1 ? changes[0] : `${changes.length} changes: ${changes.join(" · ")}`}
        </p>
        <Button type="button" variant="primary" disabled={(ops.length === 0 && writes.length === 0) || Object.keys(errors).length > 0} loading={save.pending} onClick={submit}>
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

/** Who is asked for a password. A password is typed to be stored: the current one is never shown. */
function Users({ id, users, error, onChange }: { id: string; users: readonly UserDraft[]; error?: string; onChange: (users: UserDraft[]) => void }) {
  const change = (i: number, patch: Partial<UserDraft>) => onChange(users.map((u, j) => (j === i ? { ...u, ...patch } : u)));
  const summary = users.length === 0 ? "Off" : users.map((u) => u.name || "new user").join(", ");
  return (
    <Fold title="Password protection" summary={summary} testId="route-passwords">
      <div className="space-y-3 px-5 py-4">
        <p className="text-xs text-muted">Visitors are asked for one of these users and its password. Without a user, anyone gets in.</p>
        {users.map((u, i) => (
          <div key={i} className="flex items-start gap-2">
            <TextField id={`${id}-${i}-name`} label={<span className="sr-only">User {i + 1}</span>} placeholder="User name" autoComplete="off" value={u.name} onChange={(e) => change(i, { name: e.target.value })} className="min-w-0 flex-1" />
            <TextField
              id={`${id}-${i}-password`}
              type="password"
              autoComplete="new-password"
              label={<span className="sr-only">Password of user {i + 1}</span>}
              placeholder={u.secret ? "Unchanged" : "Password"}
              hint={u.secret ? `Stored as ${u.secret}` : undefined}
              value={u.password}
              onChange={(e) => change(i, { password: e.target.value })}
              className="min-w-0 flex-1"
            />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove user ${i + 1}`} onClick={() => onChange(users.filter((_, j) => j !== i))}>
              <XIcon />
            </Button>
          </div>
        ))}
        {error && (
          <p role="alert" className="text-xs font-medium text-danger-text">
            {error}
          </p>
        )}
        <Button type="button" size="sm" onClick={() => onChange([...users, { name: "", secret: "", password: "" }])}>
          <PlusIcon />
          Add a user
        </Button>
      </div>
    </Fold>
  );
}

/** Path rules: a prefix and the services that answer it, the first rule that matches wins. */
function PathRules({ id, paths, error, onChange }: { id: string; paths: RouteDraft["paths"]; error?: string; onChange: (paths: RouteDraft["paths"]) => void }) {
  return (
    <Field id={id} label="Path rules" hint="A prefix sent to other services (one, or static and files services separated by commas); the first that matches wins." error={error} group>
      <div className="grid gap-2">
        {paths.map((p, i) => (
          <div key={i} className="flex items-center gap-2">
            <TextField id={`${id}-${i}-path`} label={<span className="sr-only">Path {i + 1}</span>} placeholder="/api" value={p.path} onChange={(e) => onChange(paths.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))} className="w-40 shrink-0" mono />
            <TextField id={`${id}-${i}-to`} label={<span className="sr-only">Services of path {i + 1}</span>} placeholder="api" value={p.to} onChange={(e) => onChange(paths.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} className="min-w-0 flex-1" mono />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove path rule ${i + 1}`} onClick={() => onChange(paths.filter((_, j) => j !== i))}>
              <XIcon />
            </Button>
          </div>
        ))}
        <div>
          <Button type="button" size="sm" onClick={() => onChange([...paths, { path: "", to: "" }])}>
            <PlusIcon />
            Add a path rule
          </Button>
        </div>
      </div>
    </Field>
  );
}
