import { LockIcon } from "lucide-react";
import type { Capability, ProxyStatus, ProxyView } from "@/contract/types";
import { Fold, Version } from "@/components/servers/parts";
import { Badge, StatusBadge, StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code";
import { Stat, STAT_GROUP } from "@/components/ui/data";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { serviceHref } from "@/lib/nav-core";
import { routeDns, routeRows, routesClosed, routesDown, syncView } from "@/lib/proxy-view-core";
import { serviceTitle } from "@/lib/server-containers-core";

/** The configuration as indented JSON when it parses; as it came when it does not. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/**
 * The reverse proxy of a server: whether the live configuration is the one the agent generates (and, when it is not, that
 * somebody changed the proxy by hand), where each host goes, the services that declare a port and have no route yet, and the
 * generated configuration itself. DNS records for routes are a reserved capability: they are shown as Planned. `status` says
 * whether the Caddy is the container Keelson started (then the tile names it) or one somebody else runs.
 */
export function ProxyOverview({ proxy, capabilities, status }: { proxy: ProxyView; capabilities: readonly Capability[] | undefined; status?: ProxyStatus }) {
  const sync = syncView(proxy);
  const rows = routeRows(proxy);
  const down = routesDown(proxy);
  const closed = routesClosed(proxy);
  const wrong = [down > 0 ? `${down} not running` : "", closed > 0 ? `${closed} closed` : ""].filter(Boolean).join(", ");
  const dns = routeDns(capabilities);
  const hosts = proxy.routes.reduce((n, r) => n + r.hosts.length, 0);

  return (
    <PageBody>
      <div className="space-y-4">
        <div className={STAT_GROUP}>
          <Stat
            label="Proxy"
            value={<span className="capitalize">{proxy.type}</span>}
            hint={status?.managed && status.container ? <span title={`Started and kept by Keelson. Admin API: ${proxy.admin}`}>Keelson runs it: <span className="font-mono">{status.container.name}</span>, {status.container.state}</span> : <span className="font-mono">{proxy.admin}</span>}
          />
          <Stat label="Configuration" value={<StatusBadge view={sync.status ?? { tone: "muted", label: "Not readable" }} className="h-7 px-3 text-[13px]" />} hint="Live against what the agent generates" />
          <Stat label="Routes" tone={wrong ? "danger" : undefined} value={rows.length} hint={wrong || `${hosts} ${hosts === 1 ? "host" : "hosts"}, all running`} />
          <Stat label="DNS records for routes" value={<StatusBadge view={dns} className="h-7 px-3 text-[13px]" />} hint="Created by the agent per route" />
        </div>
        {sync.note && (
          <Callout tone={proxy.in_sync === false ? "warning" : "muted"} title={proxy.in_sync === false ? "Out of sync" : "The live configuration is unknown"}>
            {sync.note}
          </Callout>
        )}
      </div>

      <Section title="Routes" description={wrong ? `Of ${rows.length}: ${wrong}.` : "The hosts the proxy answers to, and where each goes."}>
        <Card>
          {rows.length === 0 ? (
            <EmptyState icon={<ICONS.route />} title="No route yet" description="A service gets a route when its project's file gives it a host and its first deployment succeeds." />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Hosts</TH>
                  <TH>Goes to</TH>
                  <TH className="hidden sm:table-cell">Version</TH>
                  <TH>State</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((r) => (
                  <TR key={r.key}>
                    <TD>
                      {r.hosts.map((h) => (
                        <span key={h} className="flex items-center gap-1.5 font-mono text-xs break-all text-fg">
                          {r.protected && <LockIcon className="size-3 shrink-0 text-muted" role="img" aria-label="Password protected" />}
                          {h}
                        </span>
                      ))}
                    </TD>
                    <TD>
                      <div className="flex flex-wrap items-center gap-2">
                        {r.service ? <TextLink href={serviceHref(r.service)}>{serviceTitle(r.service)}</TextLink> : <span className="font-mono text-xs break-all">{r.target}</span>}
                        <Badge tone="outline">{r.kind}</Badge>
                      </div>
                    </TD>
                    <TD className="hidden sm:table-cell">{r.version ? <Version value={r.version} /> : <span className="text-faint">–</span>}</TD>
                    <TD>
                      <StatusText view={r.running} />
                      {r.closed && <p className="mt-0.5 text-xs text-muted">{r.closed}</p>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </Section>

      {proxy.unrouted.length > 0 && (
        <Section title="Services without a route" description="They declare a port and no route serves them yet.">
          <Card>
            <Table>
              <THead>
                <TR>
                  <TH>Service</TH>
                  <TH>Why</TH>
                </TR>
              </THead>
              <TBody>
                {proxy.unrouted.map((u) => (
                  <TR key={`${u.project}/${u.service}@${u.env}`}>
                    <TD>
                      <TextLink href={serviceHref(u)}>{serviceTitle(u)}</TextLink>
                    </TD>
                    <TD className="text-muted">{u.reason}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
        </Section>
      )}

      <Fold testId="proxy-generated" title="Generated configuration" summary="What the agent loads into the proxy">
        <div className="space-y-3 p-4">
          <p className="text-[13px] text-muted">The paths of certificate keys are replaced by the certificate&apos;s name, and password hashes are redacted.</p>
          <CodeBlock value={prettyJson(proxy.generated)} label="the generated configuration" title="caddy.json" className="[&_pre]:max-h-96" />
        </div>
      </Fold>
    </PageBody>
  );
}
