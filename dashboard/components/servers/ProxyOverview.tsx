import Link from "next/link";
import { ChevronDownIcon } from "lucide-react";
import { InlineLink, TableCard } from "@/components/layout";
import { Section, TEXT_LINK } from "@/components/servers/ledger";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Capability, ProxyView } from "@/contract/types";
import { serviceHref } from "@/lib/nav-core";
import { routeDns, routeRows, routesDown, syncView } from "@/lib/proxy-view-core";
import { serviceTitle } from "@/lib/server-containers-core";

/** One host of a route, as the proxy answers to it: a name, an address or a wildcard, so plain text rather than a link. */
function Host({ name }: { name: string }) {
  return <span className="block font-mono text-xs break-all">{name}</span>;
}

/**
 * The reverse proxy of a server: whether the live configuration is the one the agent generates (and, when it is not, that
 * somebody changed the proxy by hand), where each host goes, the services that declare a port and have no route yet, and the
 * generated configuration itself. DNS records for routes are a reserved capability: they are shown as Planned.
 */
export function ProxyOverview({ proxy, capabilities }: { proxy: ProxyView; capabilities: readonly Capability[] | undefined }) {
  const sync = syncView(proxy);
  const rows = routeRows(proxy);
  const down = routesDown(proxy);
  const dns = routeDns(capabilities);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm font-medium capitalize">{proxy.type}</span>
        {sync.status ? <StatusBadge view={sync.status} /> : <StatusBadge view={{ tone: "muted", label: "Not readable" }} />}
        <span className="font-mono text-xs text-muted-foreground">{proxy.admin}</span>
        <span className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
          DNS records for routes <StatusBadge view={dns} />
        </span>
      </div>
      {sync.note && (
        <p className="max-w-prose text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{proxy.in_sync === false ? "Out of sync." : "The live configuration is unknown."}</span> {sync.note}
        </p>
      )}

      <Section title={`Routes${down > 0 ? ` · ${down} not running` : ""}`}>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No route yet. A service gets a route when its project&apos;s file gives it a host and its first deployment succeeds.</p>
        ) : (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Hosts</TableHead>
                  <TableHead>Goes to</TableHead>
                  <TableHead className="hidden sm:table-cell">Version</TableHead>
                  <TableHead>State</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.key}>
                    <TableCell>
                      {r.hosts.map((h) => (
                        <Host key={h} name={h} />
                      ))}
                    </TableCell>
                    <TableCell>
                      {r.service ? (
                        <Link href={serviceHref(r.service)} className={TEXT_LINK}>
                          {serviceTitle(r.service)}
                        </Link>
                      ) : (
                        <span className="font-mono text-xs break-all">{r.target}</span>
                      )}
                      <p className="text-xs text-muted-foreground">{r.kind}</p>
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs sm:table-cell">{r.version ?? <span className="font-sans text-muted-foreground">-</span>}</TableCell>
                    <TableCell>
                      <StatusBadge view={r.running} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </Section>

      {proxy.unrouted.length > 0 && (
        <Section title="Services without a route">
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Service</TableHead>
                  <TableHead>Why</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {proxy.unrouted.map((u) => (
                  <TableRow key={`${u.project}/${u.service}@${u.env}`}>
                    <TableCell>
                      <InlineLink href={serviceHref(u)}>{serviceTitle(u)}</InlineLink>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{u.reason}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        </Section>
      )}

      <TableCard>
        <details className="group" data-testid="proxy-generated">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
            <span className="text-sm font-medium">Generated configuration</span>
            <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <p className="px-4 pb-3 text-sm text-muted-foreground">What the agent loads into the proxy. The paths of certificate keys are replaced by the certificate&apos;s name.</p>
          <pre className="max-h-96 overflow-auto border-t bg-muted/40 p-4 font-mono text-xs">{prettyJson(proxy.generated)}</pre>
        </details>
      </TableCard>
    </div>
  );
}

/** The configuration as indented JSON when it parses; as it came when it does not. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
