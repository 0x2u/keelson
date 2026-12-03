import { ArrowUpCircleIcon } from "lucide-react";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Fact, Facts, Meter } from "@/components/ui/data";
import { Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { agentUpdate, offersUpdate } from "@/lib/agent-binaries-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatBytes } from "@/lib/format";
import { serverHref } from "@/lib/nav-core";
import { buildView, platformFacts, storageRows } from "@/lib/server-overview-core";

// The sections of a server's System tab that read the fleet cache's snapshot.

/** The build queue: builds go and wait here, for this server's deployments and for other servers' pipelines. */
export function BuildSection({ snapshot }: { snapshot: ServerSnapshot }) {
  if (!snapshot.system) return null;
  const build = buildView(snapshot.system.build);
  const busy = build.running > 0 || build.queued > 0;
  return (
    <Section title="Build queue" description="Builds of this server's deployments and of other servers' pipelines that build here.">
      <Card>
        <div className="grid gap-5 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge view={{ tone: build.tone, label: build.text, live: build.running > 0 }} />
              <span className="text-[13px] text-muted tabular">
                {build.parallel} at once, {build.queueCapacity} may wait
              </span>
            </div>
            <div className="grid max-w-md grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs text-muted">
                  <span>Running</span>
                  <span className="font-medium text-fg tabular">
                    {build.running} / {build.parallel}
                  </span>
                </div>
                <Meter value={build.running} max={Math.max(1, build.parallel)} tone="info" size="sm" label="Builds running" className="mt-1.5" />
              </div>
              <div>
                <div className="flex justify-between text-xs text-muted">
                  <span>Waiting</span>
                  <span className="font-medium text-fg tabular">
                    {build.queued} / {build.queueCapacity}
                  </span>
                </div>
                <Meter value={build.queued} max={Math.max(1, build.queueCapacity)} tone={build.tone === "danger" ? "danger" : "warning"} size="sm" label="Builds waiting" className="mt-1.5" />
              </div>
            </div>
          </div>
        </div>
        {busy && (
          <div className="border-t px-5 py-4">
            <Facts columns={4}>
              {build.limits.map((l) => (
                <Fact key={l.label} label={l.label}>
                  <span className="tabular">{l.value}</span>
                </Fact>
              ))}
            </Facts>
          </div>
        )}
      </Card>
    </Section>
  );
}

/** What the agent keeps, by kind, and for how long: nothing is kept forever. */
export function StorageSection({ snapshot }: { snapshot: ServerSnapshot }) {
  if (!snapshot.system) return null;
  const { storage } = snapshot.system;
  return (
    <Section title="Storage and retention" description="What the agent keeps and for how long: nothing is kept forever.">
      <Card>
        <Table>
          <THead>
            <TR>
              <TH>Kept</TH>
              <TH className="text-right">Size</TH>
              <TH>For</TH>
            </TR>
          </THead>
          <TBody>
            {storageRows(storage).map((r) => (
              <TR key={r.label}>
                <TD className="font-medium text-fg">{r.label}</TD>
                <TD className="text-right whitespace-nowrap tabular">{r.bytes === undefined ? <span className="text-faint">in the database</span> : formatBytes(r.bytes)}</TD>
                <TD className="min-w-40 text-muted">{r.retention}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {storage.tables.length > 0 && (
          <p className="rounded-b-xl border-t bg-raised/30 px-5 py-2.5 text-xs text-muted">
            Largest tables of the agent&apos;s database:{" "}
            {storage.tables
              .slice(0, 3)
              .map((t) => `${t.name} ${formatBytes(t.bytes)}`)
              .join(", ")}
            .
          </p>
        )}
      </Card>
    </Section>
  );
}

/** The machine, the engine and the agent: what it runs on, and whether its agent can be updated from this dashboard. */
export function PlatformSection({ snapshot, bundledVersion, machine }: { snapshot: ServerSnapshot; bundledVersion: string | null; machine: boolean }) {
  if (!snapshot.system || !snapshot.info) return null;
  const update = machine ? "unknown" : agentUpdate(snapshot.info.version, bundledVersion);
  return (
    <Section title="Platform">
      <Card>
        <CardHeader
          title={snapshot.system.host.hostname ?? snapshot.server.name}
          description={
            <>
              Agent running since <RelativeTime at={snapshot.info.started_at} />
            </>
          }
          actions={
            offersUpdate(update) ? (
              <TextLink href={`${serverHref(snapshot.server.id)}/update`} className="inline-flex items-center gap-1 text-[13px]">
                <ArrowUpCircleIcon className="size-3.5" aria-hidden /> Agent update available
              </TextLink>
            ) : update === "newer" ? (
              <Badge tone="warning">Agent newer than this dashboard</Badge>
            ) : undefined
          }
        />
        <CardBody>
          <Facts columns={3}>
            {platformFacts(snapshot.system, snapshot.info).map((f) => (
              <Fact key={f.label} label={f.label}>
                <span className="font-mono text-xs">{f.value}</span>
              </Fact>
            ))}
          </Facts>
        </CardBody>
      </Card>
    </Section>
  );
}
