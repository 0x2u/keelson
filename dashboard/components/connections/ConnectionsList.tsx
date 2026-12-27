"use client";

import { EllipsisIcon, KeyRoundIcon, PencilIcon, PlusIcon, SearchIcon, ServerIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ConnectionDialog } from "@/components/connections/ConnectionDialog";
import { DeleteConnectionDialog } from "@/components/connections/DeleteConnectionDialog";
import { ConnectionName, TypeIcon } from "@/components/connections/parts";
import { ServerStateBadge } from "@/components/connections/ServerStateBadge";
import { ServersDialog } from "@/components/connections/ServersDialog";
import { TestConnectionButton } from "@/components/connections/TestConnectionButton";
import { DisabledWithReason } from "@/components/kit/actions";
import { Badge, StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import { MetaItem, PageHeader, PageBody, Section } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { ConnectionType } from "@/contract/types";
import { describeTest, type ConnectionRow, type ConnectionsPage } from "@/lib/connections-core";
import { cn } from "@/lib/utils";

type Dialog = { kind: "create" } | { kind: "edit" | "servers" | "delete"; ref: string };

const ALL = "";

/** A row that needs a look: a required value missing, or a server that holds another copy (or none). */
const needsLook = (r: ConnectionRow): boolean => r.missing.length > 0 || r.servers.some((s) => s.state === "stale" || s.state === "absent");

/**
 * The library of connections: a card per connection with its secrets (set or missing), the servers that hold it and whether
 * they hold the current secrets, who uses it, and its last test; filtered by type or name. Then what servers hold that the
 * library does not know.
 */
export function ConnectionsList({ page, adding }: { page: ConnectionsPage; adding?: string }) {
  const [dialog, setDialog] = useState<Dialog | null>(adding ? { kind: "create" } : null);
  const [type, setType] = useState(ALL);
  const [query, setQuery] = useState("");
  const row = dialog && dialog.kind !== "create" ? page.rows.find((r) => r.ref === dialog.ref) : undefined;
  const typeOf = (name: string) => page.types.find((t) => t.name === name);
  const close = () => setDialog(null);
  const rowType = row ? typeOf(row.type) : undefined;
  const counts = new Map<string, number>();
  for (const r of page.rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  const q = query.trim().toLowerCase();
  const shown = page.rows.filter((r) => (type === ALL || r.type === type) && (q === "" || r.ref.includes(q) || r.usedBy.some((u) => u.label.toLowerCase().includes(q))));
  const attention = page.rows.filter(needsLook).length;
  const noTypes = page.types.length === 0;

  const add = (
    <Button type="button" variant="primary" disabled={noTypes} onClick={() => setDialog({ kind: "create" })}>
      <PlusIcon aria-hidden />
      Add connection
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Connections"
        description="The bots, webhooks, buckets, registries and accounts this dashboard and its servers talk to, added once and used wherever they are needed. Secrets are stored encrypted and sent to a server only when you assign the connection to it."
        meta={
          page.rows.length > 0 ? (
            <>
              <MetaItem>
                <span className="tabular">{page.rows.length}</span> {page.rows.length === 1 ? "connection" : "connections"}
              </MetaItem>
              <MetaItem>
                <span className="tabular">{page.servers.length}</span> {page.servers.length === 1 ? "server" : "servers"} can hold them
              </MetaItem>
              {attention > 0 && (
                <span className="inline-flex items-center gap-1.5 text-warning-text">
                  <StatusDot tone="warning" />
                  <span className="tabular">{attention}</span> {attention === 1 ? "needs" : "need"} a look
                </span>
              )}
            </>
          ) : undefined
        }
        actions={noTypes ? <DisabledWithReason reason="Adding a connection needs a server that answers.">{add}</DisabledWithReason> : add}
      />
      <PageBody>
        {noTypes && (
          <Callout tone="warning" title="No connection types yet">
            The list of types comes from a server&apos;s agent, and no server answers now. Connections are shown below; adding or editing one needs a server that answers.
          </Callout>
        )}

        {page.rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ICONS.connection />}
              title="No connections yet"
              description="A connection is a bot, a webhook, a backup bucket, a registry, GitHub or Cloudflare, added once and used wherever it is needed."
              actions={noTypes ? undefined : add}
            />
          </Card>
        ) : (
          <Section title="Library" description="Each connection is written type/name in the files that use it.">
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label="Filter by type" className="no-scrollbar -mx-1 flex max-w-full items-center gap-1 overflow-x-auto px-1 py-0.5">
                {[[ALL, page.rows.length] as const, ...[...counts.entries()]].map(([t, n]) => {
                  const on = type === t;
                  return (
                    <button
                      key={t || "all"}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setType(t)}
                      className={cn(
                        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-3 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent",
                        on ? "bg-fg text-canvas" : "bg-raised text-muted shadow-[inset_0_0_0_1px_var(--line)] hover:text-fg",
                      )}
                    >
                      {t === ALL ? "All" : <span className="font-mono text-xs">{t}</span>}
                      <span className={cn("tabular text-xs", on ? "text-canvas/70" : "text-faint")}>{n}</span>
                    </button>
                  );
                })}
              </div>
              <div className="relative ml-auto w-full sm:w-64">
                <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
                <Input type="search" aria-label="Find a connection" placeholder="Find by name or user" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-9" />
              </div>
            </div>
            {shown.length === 0 ? (
              <Card>
                <EmptyState
                  size="row"
                  icon={<SearchIcon />}
                  title="No connection matches."
                  actions={
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setType(ALL);
                        setQuery("");
                      }}
                    >
                      Clear the filter
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {shown.map((r) => (
                  <ConnectionCard key={r.ref} row={r} type={typeOf(r.type)} onOpen={(kind) => setDialog({ kind, ref: r.ref })} />
                ))}
              </div>
            )}
          </Section>
        )}

        {page.foreign.length > 0 && (
          <Section
            id="foreign"
            title="Only on servers"
            description="Held by a server and not in this library (written from the command line, or before this dashboard). Their secrets cannot be read back, so they cannot be edited here."
          >
            <Card className="overflow-hidden">
              <Table>
                <THead>
                  <TR>
                    <TH>Connection</TH>
                    <TH>Used by</TH>
                    <TH>Servers</TH>
                  </TR>
                </THead>
                <TBody>
                  {page.foreign.map((f) => (
                    <TR key={f.ref}>
                      <TD>
                        <span className="flex items-center gap-2.5">
                          <TypeIcon type={f.type} size="sm" />
                          <ConnectionName refText={f.ref} className="text-[13px]" />
                        </span>
                      </TD>
                      <TD className="text-[13px]">{f.usedBy.length === 0 ? <span className="text-faint">Nothing</span> : f.usedBy.map((u) => u.label).join(", ")}</TD>
                      <TD className="text-[13px] text-muted">{f.servers.map((s) => s.name).join(", ")}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </Card>
          </Section>
        )}
      </PageBody>

      {dialog?.kind === "create" && <ConnectionDialog mode="create" types={page.types} servers={page.servers} initialType={adding} github={page.github} onClose={close} />}
      {dialog?.kind === "edit" && row && rowType && <ConnectionDialog mode="edit" type={rowType} row={row} onClose={close} />}
      {dialog?.kind === "servers" && row && <ServersDialog row={row} servers={page.servers} onClose={close} />}
      {dialog?.kind === "delete" && row && <DeleteConnectionDialog row={row} onClose={close} />}
    </>
  );
}

/** The secret fields of a connection as chips: set, or missing (required and empty). A free type lists its own secret names. */
function Secrets({ row, type }: { row: ConnectionRow; type: ConnectionType | undefined }) {
  const declared = type && !type.free ? type.fields.filter((f) => f.secret).map((f) => f.name) : row.secretNames;
  const names = [...new Set([...declared, ...row.secretNames])];
  if (names.length === 0) return <span className="text-[13px] text-faint">No secret</span>;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Secrets">
      {names.map((n) => {
        const set = row.secretNames.includes(n);
        const missing = row.missing.includes(n);
        return (
          <li key={n}>
            <Badge tone={set ? "success" : missing ? "warning" : "outline"} className="font-mono" title={set ? `${n} is set` : missing ? `${n} is required and has no value` : `${n} is not set (optional)`}>
              <KeyRoundIcon aria-hidden />
              {n}
              <span className="sr-only">{set ? " set" : missing ? " missing" : " not set"}</span>
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

function ConnectionCard({ row, type, onOpen }: { row: ConnectionRow; type: ConnectionType | undefined; onOpen: (kind: "edit" | "servers" | "delete") => void }) {
  const editable = type !== undefined;
  const look = needsLook(row);
  return (
    <Card className="flex flex-col" data-connection={row.ref}>
      <div className="flex items-start gap-3 px-4 pt-4 pb-3">
        <TypeIcon type={row.type} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] leading-6 font-semibold">
            <ConnectionName refText={row.ref} />
          </h3>
          <p className="truncate text-xs text-muted" title={row.summary}>
            {row.summary || row.type}
          </p>
        </div>
        <Menu>
          <MenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Actions for ${row.ref}`}>
              <EllipsisIcon aria-hidden />
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem disabled={!editable} onSelect={() => onOpen("edit")}>
              <PencilIcon /> Edit
            </MenuItem>
            {row.scope === "agent" && (
              <MenuItem onSelect={() => onOpen("servers")}>
                <ServerIcon /> Servers
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem tone="danger" onSelect={() => onOpen("delete")}>
              <Trash2Icon /> Delete {row.ref}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>

      <div className="grid flex-1 content-start gap-4 px-4 pb-4">
        {row.missing.length > 0 && (
          <p className="flex items-start gap-2 text-xs font-medium text-warning-text">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            Missing {row.missing.join(", ")}
          </p>
        )}
        <Part label="Secrets">
          <Secrets row={row} type={type} />
        </Part>
        <Part label="Servers">
          {row.scope === "dashboard" ? (
            <span className="text-[13px] text-muted">Used by the dashboard</span>
          ) : row.servers.length === 0 ? (
            <span className="text-[13px] text-faint">Not on any server</span>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {row.servers.map((s) => (
                <ServerStateBadge key={s.id} name={s.name} state={s.state} />
              ))}
            </div>
          )}
        </Part>
        <Part label="Used by">
          {row.usedBy.length === 0 ? (
            <span className="text-[13px] text-faint">Nothing</span>
          ) : (
            <ul className="grid gap-0.5 text-[13px]">
              {row.usedBy.slice(0, 3).map((u) => (
                <li key={`${u.serverId}:${u.label}`} className="truncate">
                  <span className={cn(u.kind === "service" && "font-mono text-[12.5px]")}>{u.label}</span> <span className="text-faint">on {u.serverName}</span>
                </li>
              ))}
              {row.usedBy.length > 3 && <li className="text-muted">and {row.usedBy.length - 3} more</li>}
            </ul>
          )}
        </Part>
      </div>

      <div className={cn("flex flex-wrap items-center gap-2 rounded-b-xl border-t px-4 py-2.5", look ? "bg-warning-soft/40" : "bg-raised/40")}>
        <span className="mr-auto flex min-w-0 items-center gap-2 text-xs text-muted">
          <StatusDot tone={row.lastTest ? (row.lastTest.ok ? "success" : "danger") : "muted"} />
          <span className="truncate">
            {describeTest(row.lastTest)}
            {row.lastTest && (
              <>
                {" "}
                <RelativeTime at={row.lastTest.at} className="text-faint" />
              </>
            )}
          </span>
        </span>
        {row.testable && <TestConnectionButton type={row.type} name={row.name} />}
        {row.scope === "agent" && (
          <Button type="button" variant="ghost" size="xs" onClick={() => onOpen("servers")}>
            <ServerIcon aria-hidden />
            Servers
          </Button>
        )}
        {editable ? (
          <Button type="button" variant="ghost" size="xs" onClick={() => onOpen("edit")}>
            Edit
          </Button>
        ) : (
          <DisabledWithReason reason="Its type is not known until a server answers.">
            <Button type="button" variant="ghost" size="xs" disabled>
              Edit
            </Button>
          </DisabledWithReason>
        )}
      </div>
    </Card>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <p className="text-xs font-medium text-faint">{label}</p>
      {children}
    </div>
  );
}
