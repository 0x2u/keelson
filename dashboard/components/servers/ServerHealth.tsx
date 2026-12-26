import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import type { DiskUsage, HostHistory } from "@/contract/types";
import { CleanUp } from "@/components/servers/CleanUp";
import { Fold } from "@/components/servers/parts";
import { Meter, Sparkline, Stat, STAT_GROUP } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { Section } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import type { Loaded } from "@/lib/data";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatBytes } from "@/lib/format";
import { cleanupView } from "@/lib/cleanup-core";
import { assess, formatUptime, loadTone, usageTone } from "@/lib/health-core";
import type { Tone } from "@/lib/status-core";

const pct = (used: number, total: number) => (total > 0 ? Math.round((used / total) * 100) : 0);

/** The line of a tile: the tone of the level, or the accent while it is fine. */
const lineTone = (tone: Tone | undefined): Tone | "accent" => (tone === undefined || tone === "success" ? "accent" : tone);

/**
 * The machine now, as four tiles: load per CPU, memory, disk and the engine. Under each figure, its last day when the history
 * came (`history`), else nothing. What is over a limit is said in one line above them.
 */
export function ResourcesSection({ snapshot, history }: { snapshot: Pick<ServerSnapshot, "server" | "reach" | "system">; history?: HostHistory }) {
  // An agent that does not answer is said once, at the top of the page.
  if (snapshot.reach !== "up") return null;

  if (snapshot.system === undefined) {
    return (
      <Section title="Resources now">
        <Callout tone="muted">
          The agent answers, but not its health overview yet. If this stays, <Link href={`/servers/${encodeURIComponent(snapshot.server.id)}/update`}>update the agent</Link>.
        </Callout>
      </Section>
    );
  }

  const sys = snapshot.system;
  const { host, engine } = sys;
  const verdict = assess(sys);
  const memUsed = host.memory ? host.memory.total - host.memory.available : 0;
  const diskUsed = host.disk ? host.disk.total - host.disk.free : 0;
  const swapUsed = host.memory ? host.memory.swap_total - host.memory.swap_free : 0;
  const loadT = host.load ? loadTone(host.load.one, host.cpus) : undefined;
  const memT = host.memory ? usageTone(memUsed, host.memory.total) : undefined;
  const diskT = host.disk ? usageTone(diskUsed, host.disk.total) : undefined;
  const points = history?.points ?? [];
  const cpus = history?.cpus || host.cpus || 1;
  const series = (pick: (p: (typeof points)[number]) => number | undefined) => points.map(pick).filter((v): v is number => typeof v === "number");
  const loadSeries = series((p) => (p.load === undefined ? undefined : p.load / cpus));
  const memSeries = series((p) => p.mem_percent);
  const diskSeries = series((p) => p.disk_percent);
  const chart = (values: number[], tone: Tone | undefined, label: string, max?: number) => (values.length > 1 ? <Sparkline values={values} max={max} tone={lineTone(tone)} label={`${label} over the last 24 hours`} /> : undefined);

  return (
    <Section title="Resources now">
      {verdict.reasons.length > 0 && (
        <Callout tone={verdict.tone === "danger" ? "danger" : "warning"} icon={<TriangleAlertIcon />} className="mb-4">
          <span className="font-medium text-fg">{verdict.reasons.join(" · ")}</span>
        </Callout>
      )}
      <div className={STAT_GROUP}>
        <Stat
          label="Load per CPU"
          tone={loadT === "success" ? undefined : loadT}
          value={host.load ? (host.load.one / Math.max(1, host.cpus)).toFixed(2) : "–"}
          hint={host.load ? `${host.load.one.toFixed(2)} · ${host.load.five.toFixed(2)} · ${host.load.fifteen.toFixed(2)} on ${host.cpus} CPU${host.cpus === 1 ? "" : "s"}` : "Not available"}
          chart={chart(loadSeries, loadT, "Load per CPU")}
        />
        <Stat
          label="Memory"
          tone={memT === "success" ? undefined : memT}
          value={host.memory ? pct(memUsed, host.memory.total) : "–"}
          unit={host.memory ? "%" : undefined}
          hint={
            host.memory
              ? `${formatBytes(memUsed)} of ${formatBytes(host.memory.total)}, ${formatBytes(host.memory.available)} available${host.memory.swap_total > 0 ? `, swap ${formatBytes(swapUsed)} of ${formatBytes(host.memory.swap_total)}` : ""}`
              : "Not available"
          }
          chart={chart(memSeries, memT, "Memory used", 100) ?? (host.memory ? <div className="px-4 pb-4"><Meter value={pct(memUsed, host.memory.total)} tone={memT} limit={85} label="Memory used" /></div> : undefined)}
        />
        <Stat
          label="Disk"
          tone={diskT === "success" ? undefined : diskT}
          value={host.disk ? pct(diskUsed, host.disk.total) : "–"}
          unit={host.disk ? "%" : undefined}
          hint={
            host.disk ? (
              <>
                {formatBytes(host.disk.free)} free of {formatBytes(host.disk.total)} on <span className="font-mono">{host.disk.path}</span>
              </>
            ) : (
              "Not available"
            )
          }
          chart={chart(diskSeries, diskT, "Disk used", 100) ?? (host.disk ? <div className="px-4 pb-4"><Meter value={pct(diskUsed, host.disk.total)} tone={diskT} limit={85} label="Disk used" /></div> : undefined)}
        />
        <Stat
          label="Engine"
          tone={engine ? undefined : "danger"}
          value={engine ? <span className="text-xl">Docker {engine.version}</span> : <span className="text-base text-danger-text">{sys.engine_error ?? "Not available"}</span>}
          hint={engine ? `${engine.running} running of ${engine.containers} containers, ${engine.images} images${host.uptime_seconds !== undefined ? `, up ${formatUptime(host.uptime_seconds)}` : ""}` : undefined}
          chart={engine && engine.containers > 0 ? <div className="px-4 pb-4"><Meter value={engine.running} max={engine.containers} tone="success" label="Containers running" /></div> : undefined}
        />
      </div>
    </Section>
  );
}

/** The tiles with their last day: the history comes from the agent, so it streams in after the page. */
export async function ResourcesWithHistory({ snapshot, history }: { snapshot: Pick<ServerSnapshot, "server" | "reach" | "system">; history: Promise<Loaded<HostHistory>> }) {
  const result = await history;
  return <ResourcesSection snapshot={snapshot} history={result.data} />;
}

const AGE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 months ago" for an image's creation date. */
function age(created: string, now: number): string {
  const days = Math.round((Date.parse(created) - now) / 86_400_000);
  if (Math.abs(days) < 60) return AGE.format(days, "day");
  return AGE.format(Math.round(days / 30), "month");
}

/** What Docker keeps on disk, and what could go: the engine's own accounting, so it is slow to load. Folded away. */
export async function DockerDisk({ serverId, canDeploy, disk }: { serverId: string; canDeploy: boolean; disk: Promise<Loaded<DiskUsage>> }) {
  const result = await disk;
  if (result.error !== undefined) {
    return (
      <Section title="Docker disk usage">
        <Callout tone="warning" title="Could not be read">
          {result.error}
        </Callout>
      </Section>
    );
  }
  const u = result.data;
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const rows: { label: string; size: number; detail: string }[] = [
    {
      label: "Images",
      size: u.images.size,
      detail: u.images.unused === 0 ? `${u.images.count}, all in use` : `${u.images.count} (${u.images.unused} unused, at least ${formatBytes(u.images.reclaimable)} to free)`,
    },
    { label: "Containers", size: u.containers.size, detail: `${u.containers.count}, writable layers only` },
    { label: "Volumes", size: u.volumes.size, detail: `${u.volumes.count}${u.volumes.unused > 0 ? ` (${u.volumes.unused} unused)` : ""}` },
    { label: "Build cache", size: u.build_cache.size, detail: `${u.build_cache.count} ${u.build_cache.count === 1 ? "entry" : "entries"}, ${formatBytes(u.build_cache.reclaimable)} not in use` },
  ];
  const total = rows.reduce((sum, r) => sum + r.size, 0);
  const reclaimable = u.images.reclaimable + u.build_cache.reclaimable;
  const cleanup = cleanupView(u);

  return (
    <Fold testId="docker-disk" title="Docker disk usage" summary={`${formatBytes(total)}${reclaimable > 0 ? ` · at least ${formatBytes(reclaimable)} could be freed` : ""}`}>
      <p className="max-w-prose px-4 pt-4 pb-2 text-[13px] text-muted">
        Container logs are not counted: the agent does not read the engine&apos;s data directory. They are rotated by default. The agent already removes a service&apos;s old images after each deployment (
        <code className="font-mono text-xs">keep_images</code>).
      </p>
      {cleanup && (
        <div className="flex flex-wrap items-center gap-3 px-4 py-1">
          <CleanUp serverId={serverId} canDeploy={canDeploy} view={cleanup} />
          <span className="text-xs text-muted">Build cache and unused images Keelson built: at least {formatBytes(cleanup.bytes)}.</span>
        </div>
      )}
      <div className="grid gap-x-4 gap-y-3 px-4 py-3 sm:grid-cols-4">
        {rows.map((r) => (
          <div key={r.label} className="min-w-0">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="text-muted">{r.label}</span>
              <span className="font-medium text-fg tabular">{formatBytes(r.size)}</span>
            </div>
            <Meter value={r.size} max={Math.max(1, total)} tone="info" size="sm" label={`${r.label}: ${formatBytes(r.size)}`} className="mt-1.5" />
            <p className="mt-1 text-xs text-faint">{r.detail}</p>
          </div>
        ))}
      </div>
      {u.images.largest.length > 0 && (
        <div className="border-t pt-3">
          <h3 className="px-4 text-[13px] font-medium text-fg">
            Unused images
            {u.images.unused > u.images.largest.length && <span className="ml-2 font-normal text-muted">the {u.images.largest.length} largest of {u.images.unused}</span>}
          </h3>
          <Table>
            <THead>
              <TR>
                <TH>Image</TH>
                <TH className="text-right">Frees</TH>
                <TH className="text-right">Created</TH>
              </TR>
            </THead>
            <TBody>
              {u.images.largest.map((img) => (
                <TR key={img.id}>
                  <TD className="max-w-0 truncate font-mono text-xs" title={(img.tags ?? []).join(", ") || img.id}>
                    {img.tags && img.tags.length > 0 ? img.tags.join(", ") : <span className="text-muted">untagged {img.id.replace("sha256:", "").slice(0, 12)}</span>}
                  </TD>
                  <TD className="text-right tabular">{formatBytes(img.size)}</TD>
                  <TD className="text-right whitespace-nowrap text-muted">{age(img.created, now)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </Fold>
  );
}
