import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { DiskUsage } from "@/contract/types";
import type { Loaded } from "@/lib/data";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatBytes } from "@/lib/format";
import { assess, formatUptime, loadTone, usageTone } from "@/lib/health-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";
import { InlineLink } from "@/components/layout";
import { Section } from "@/components/servers/ledger";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const OVER: Record<Tone, string> = { success: "", info: "", muted: "", warning: "text-warning-text", danger: "text-destructive-text" };

/** One measure as a quiet line: its name, the number and a line of detail. Only a measure over its threshold takes a colour. */
function Measure({ label, tone, value, detail }: { label: string; tone?: Tone; value: ReactNode; detail?: ReactNode }) {
  return (
    <div className="grid min-h-10 grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 tabular", tone && OVER[tone])}>
        {value}
        {detail && <span className="text-muted-foreground"> · {detail}</span>}
      </dd>
    </div>
  );
}

const unknown = <span className="text-muted-foreground">Not available</span>;

/** Reachability, load, memory, disk and the engine, one measure per row. What is over a limit is said in one line under the heading. */
export function ServerHealth({ snapshot }: { snapshot: Pick<ServerSnapshot, "server" | "reach" | "system" | "lastSeen"> }) {
  const serverId = snapshot.server.id;

  // An agent that does not answer is said once, at the top of the page.
  if (snapshot.reach !== "up") return null;

  if (snapshot.system === undefined) {
    return (
      <Section title="Resources now">
        <p className="text-sm text-muted-foreground">
          The agent answers, but not its health overview yet. If this stays, <InlineLink href={`/servers/${serverId}/update`}>update the agent</InlineLink>.
        </p>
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

  return (
    <Section title="Resources now">
      {verdict.reasons.length > 0 && <p className="text-sm text-muted-foreground">{verdict.reasons.join(" · ")}</p>}
      <dl className="divide-y overflow-hidden rounded-lg border bg-card">
        <Measure
          label="Load"
          tone={loadT}
          value={host.load ? `${host.load.one.toFixed(2)}` : unknown}
          detail={host.load ? `${host.load.five.toFixed(2)} · ${host.load.fifteen.toFixed(2)} on ${host.cpus} CPU${host.cpus === 1 ? "" : "s"}` : undefined}
        />
        <Measure
          label="Memory"
          tone={memT}
          value={host.memory ? `${formatBytes(memUsed)} of ${formatBytes(host.memory.total)}` : unknown}
          detail={host.memory ? `${formatBytes(host.memory.available)} available${host.memory.swap_total > 0 ? `, swap ${formatBytes(swapUsed)} of ${formatBytes(host.memory.swap_total)}` : ""}` : undefined}
        />
        <Measure
          label="Disk"
          tone={diskT}
          value={host.disk ? `${formatBytes(host.disk.free)} free of ${formatBytes(host.disk.total)}` : unknown}
          detail={host.disk ? <span className="font-mono text-xs">{host.disk.path}</span> : undefined}
        />
        <Measure
          label="Engine"
          value={engine ? `Docker ${engine.version}` : <span className="text-destructive-text">{sys.engine_error ?? "Not available"}</span>}
          detail={
            engine
              ? `${engine.running} running of ${engine.containers} containers, ${engine.images} images${host.uptime_seconds !== undefined ? `, up ${formatUptime(host.uptime_seconds)}` : ""}`
              : undefined
          }
        />
      </dl>
    </Section>
  );
}

const AGE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 months ago" for an image's creation date. */
function age(created: string, now: number): string {
  const days = Math.round((Date.parse(created) - now) / 86_400_000);
  if (Math.abs(days) < 60) return AGE.format(days, "day");
  return AGE.format(Math.round(days / 30), "month");
}

/** What Docker keeps on disk, and what could go: the engine's own accounting, so it is slow to load. */
export async function DockerDisk({ disk }: { disk: Promise<Loaded<DiskUsage>> }) {
  const result = await disk;
  if (result.error !== undefined) {
    return (
      <Section title="Docker disk usage">
        <p className="text-sm text-muted-foreground">Could not be read: {result.error}</p>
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
    {
      label: "Build cache",
      size: u.build_cache.size,
      detail: `${u.build_cache.count} entries, ${formatBytes(u.build_cache.reclaimable)} not in use`,
    },
  ];

  const total = rows.reduce((sum, r) => sum + r.size, 0);
  const reclaimable = u.images.reclaimable + u.build_cache.reclaimable;

  return (
    <div className="overflow-hidden rounded-lg border bg-card [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
      <details className="group" data-testid="docker-disk">
        <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 text-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="font-medium">Docker disk usage</span>
            <span className="text-muted-foreground tabular">
              {formatBytes(total)}
              {reclaimable > 0 && ` · at least ${formatBytes(reclaimable)} could be freed`}
            </span>
          </span>
          <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-5 border-t pb-3">
          <p className="max-w-prose px-4 pt-3 text-sm text-muted-foreground">
            Container logs are not counted: the agent does not read the engine&apos;s data directory. They are rotated by default. The agent already removes a service&apos;s old images after each deployment (<code className="font-mono text-xs">keep_images</code>).
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead className="hidden sm:table-cell">Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.label}>
                  <TableCell>{r.label}</TableCell>
                  <TableCell className="text-right tabular">{formatBytes(r.size)}</TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">{r.detail}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {u.images.largest.length > 0 && (
            <div className="space-y-2">
              <h3 className="px-4 text-sm font-medium">
                Unused images
                {u.images.unused > u.images.largest.length && <span className="ml-2 font-normal text-muted-foreground">the {u.images.largest.length} largest of {u.images.unused}</span>}
              </h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Image</TableHead>
                    <TableHead className="text-right">Frees</TableHead>
                    <TableHead className="text-right">Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {u.images.largest.map((img) => (
                    <TableRow key={img.id}>
                      <TableCell className="max-w-0 truncate font-mono text-xs" title={(img.tags ?? []).join(", ") || img.id}>
                        {img.tags && img.tags.length > 0 ? img.tags.join(", ") : <span className="text-muted-foreground">untagged {img.id.replace("sha256:", "").slice(0, 12)}</span>}
                      </TableCell>
                      <TableCell className="text-right tabular">{formatBytes(img.size)}</TableCell>
                      <TableCell className="text-right text-muted-foreground">{age(img.created, now)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
