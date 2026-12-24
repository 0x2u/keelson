import { SearchIcon } from "lucide-react";
import Form from "next/form";
import Link from "next/link";
import { PastLogPanel } from "@/components/service/PastLogPanel";
import { StatusText } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Section } from "@/components/ui/page";
import { PillLinks } from "@/components/ui/tabs";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { DeploymentSummary, PastLog, PastLogLines } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import { splitRef } from "@/lib/image-ref-core";
import { deploymentHref } from "@/lib/nav-core";
import { pastLogHref, pastRows, pastSummary, type PastLogSelection } from "@/lib/past-logs-core";
import { deploymentStatus, type StatusView } from "@/lib/status-core";

function versionLabel(log: PastLog): string {
  if (!log.version) return log.container;
  const { tag, digest } = splitRef(log.version);
  return tag ?? (digest ? `@${digest}` : log.version);
}

/** How the deployment that started the container ended; one that is no longer listed still opens. */
function DeploymentLabel({ view }: { view?: StatusView }) {
  return view ? <StatusText view={view} /> : <span className="text-accent-text">Open</span>;
}

/** The logs kept of a service, newest first; a row opens its log. `base` is the tab's address. */
export function PastLogList({ logs, deployments, base, open }: { logs: readonly PastLog[]; deployments: readonly DeploymentSummary[]; base: string; open?: string }) {
  const outcomes = new Map(deployments.map((d) => [d.id, deploymentStatus(d.status)]));
  return (
    <Card>
      <Table>
        <THead>
          <TR>
            <TH>Version</TH>
            <TH>Deployment</TH>
            <TH className="text-right">Lines</TH>
            <TH className="text-right">Size kept</TH>
            <TH className="text-right">Ended</TH>
          </TR>
        </THead>
        <TBody>
          {logs.map((l) => (
            <TR key={l.id} className={l.id === open ? "bg-raised/60" : undefined}>
              <TD>
                <RowLink href={`${pastLogHref(base, { id: l.id, text: "" })}#log`} aria-current={l.id === open ? "true" : undefined} className="font-mono text-[12.5px]" title={l.version ?? l.container}>
                  {versionLabel(l)}
                </RowLink>
              </TD>
              <TD className="whitespace-nowrap">
                {l.deployment_id ? (
                  <Link href={deploymentHref(l.deployment_id)} className="relative z-10 underline-offset-4 hover:underline">
                    <DeploymentLabel view={outcomes.get(l.deployment_id)} />
                  </Link>
                ) : (
                  <span className="text-muted">Adopted container</span>
                )}
              </TD>
              <TD className="tabular text-right whitespace-nowrap text-muted">{l.lines.toLocaleString("en-US")}</TD>
              <TD className="tabular text-right whitespace-nowrap text-muted">{formatBytes(l.bytes)}</TD>
              <TD className="text-right whitespace-nowrap text-muted">
                <RelativeTime at={l.ended_at} className="relative z-10" />
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

/**
 * One past log, searched on the server that keeps it: the text and the stream are in the address, so a search can be shared.
 * `path` and `hidden` are the tab's address, split as a GET form needs it.
 */
export function PastLogView({ result, selection, base, path, hidden }: { result: PastLogLines; selection: PastLogSelection; base: string; path: string; hidden: [string, string][] }) {
  const { log } = result;
  const streams = [
    { label: "All", stream: undefined },
    { label: "stdout", stream: "stdout" as const },
    { label: "stderr", stream: "stderr" as const },
  ];
  return (
    <Section id="log" className="scroll-mt-32" title={`Log of ${versionLabel(log)}`} description={<span className="font-mono text-[12.5px]">{log.container}</span>}>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
          <Form action={path} scroll={false} className="flex w-full items-center gap-2 sm:w-auto" key={`${log.id}:${selection.text}`}>
            {hidden.map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <input type="hidden" name="log" value={log.id} />
            {selection.stream && <input type="hidden" name="stream" value={selection.stream} />}
            <div className="relative w-full sm:w-72">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
              <Input type="search" name="q" defaultValue={selection.text} maxLength={200} placeholder="Search the whole log" aria-label="Search the whole log" className="h-8 pl-8 text-[13px]" />
            </div>
            <Button type="submit" size="sm" variant="secondary">
              Search
            </Button>
          </Form>
          <PillLinks label="Stream" items={streams.map((s) => ({ href: pastLogHref(base, { ...selection, stream: s.stream, id: log.id }), label: s.label, active: selection.stream === s.stream }))} />
        </div>
        <PastLogPanel key={log.id} rows={pastRows(result.lines)} text={selection.text} name={log.container} summary={pastSummary(result, selection)} truncated={log.truncated} />
      </Card>
    </Section>
  );
}
