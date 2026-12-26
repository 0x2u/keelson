import { ArrowRightIcon, LockIcon } from "lucide-react";
import Link from "next/link";
import { AddRouteButton, EditRouteButton, RemoveRouteButton, type RouteListChoice } from "@/components/projects/RouteEditor";
import { SiteState } from "@/components/projects/SiteState";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import type { RouteView } from "@/contract/types";
import { projectTabHref } from "@/lib/nav-core";
import { routeReaches } from "@/lib/project-pipeline-core";
import type { ProjectDocument } from "@/lib/project-pipeline-data";
import { routeKind, routeTarget, type RouteKindLabel } from "@/lib/project-view-core";
import type { Placement } from "@/lib/projects-core";
import { listOfEnv, routeLists, routeRows } from "@/lib/routes-edit-core";
import type { SiteCheck } from "@/lib/site-watch-core";
import { isMap, list, same } from "@/lib/stage-edit-core";

const KIND_TONE: Record<RouteKindLabel, "accent" | "info" | "muted" | "outline"> = { Service: "accent", "Ordered files": "accent", Upstream: "info", Redirect: "muted" };

const restrictions = (r: RouteView): string[] => [
  ...(r.basic_auth ? [`password (${r.basic_auth.users.join(", ")})`] : []),
  ...(r.allow.length > 0 ? [`only ${r.allow.join(", ")}`] : []),
  ...(r.certificate ? [`certificate ${r.certificate}`] : []),
  ...(Object.keys(r.headers).length > 0 ? [`${Object.keys(r.headers).length} header${Object.keys(r.headers).length === 1 ? "" : "s"}`] : []),
];

/**
 * The hosts the proxy answers to for this project and where each sends traffic, one row per route of the file. With the
 * file (`file`: read for an operator who may write), each route has its form and new ones can be added; `focus` (the
 * pencil of a service's Live stage) narrows the list to the routes that reach that service, and opens the form of a new
 * one when none does.
 */
export function RoutesTab({ placement, file, passwords = false, sites = [], focus }: { placement: Placement; file?: ProjectDocument; passwords?: boolean; sites?: readonly SiteCheck[]; focus?: { service: string; env: string } }) {
  const p = placement.project;
  const config = projectTabHref(p.name, "config");
  const service = focus && p.services.find((s) => s.service === focus.service && s.env === focus.env);
  const all = routeRows(file?.doc, p.routes);
  const rows = service ? all.filter((r) => r.envs.includes(service.env) && routeReaches({ ...r.view, env: service.env }, service)) : all;
  const services = [...new Map(p.services.filter((s) => s.kind !== "job" && s.kind !== "database").map((s) => [s.service, { name: s.service, kind: s.kind }])).values()];
  const declared = isMap(file?.doc) ? list(file.doc.secrets) : [];
  const common = file && { serverId: placement.server.id, project: p.name, baseHash: file.hash, services, declared, passwords };
  // A new route goes to the list the focused environment takes its routes from, else the project's.
  const lists: RouteListChoice[] = file ? routeLists(file.doc).map((l) => ({ path: l.path, label: l.env ? `${l.env}'s own routes (they replace the project's there)` : "The project's routes (every environment without its own)" })) : [];
  const preferred = focus && file ? listOfEnv(file.doc, focus.env) : undefined;
  const ordered = preferred ? [...lists.filter((l) => same(l.path, preferred)), ...lists.filter((l) => !same(l.path, preferred))] : lists;
  const add = common && <AddRouteButton {...common} lists={ordered} {...(service ? { service: service.service } : {})} defaultOpen={Boolean(service) && rows.length === 0} />;
  const description = file ? (
    <>
      The hosts the proxy of {placement.server.name} answers to for this project. A save writes a new version of the file, kept in <TextLink href={config}>Configuration</TextLink>.
    </>
  ) : (
    <>
      The hosts the proxy of {placement.server.name} answers to for this project. They are declared in <TextLink href={config}>Configuration</TextLink>.
    </>
  );
  return (
    <Section title="Routes" description={all.length > 0 || file ? description : undefined} actions={add}>
      {service && (
        <Callout tone="muted" className="mb-3">
          The routes that reach {service.service} in {service.env}.{" "}
          <Link href={`${projectTabHref(p.name, "routes")}?${new URLSearchParams({ server: placement.server.id })}`} className="font-medium text-accent-text hover:underline">
            Show every route
          </Link>
        </Callout>
      )}
      <Card>
        {rows.length === 0 ? (
          <EmptyState
            icon={<ICONS.route />}
            title="No routes"
            description={
              service ? (
                <>
                  No route reaches {service.service} in {service.env} yet.
                </>
              ) : file ? (
                <>Nothing of this project is exposed through the proxy yet: add a route for a host.</>
              ) : (
                <>
                  Nothing of this project is exposed through the proxy yet. Declare a host for an environment in <TextLink href={config}>Configuration</TextLink>.
                </>
              )
            }
          />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Hosts</TH>
                <TH>Environment</TH>
                <TH>Kind</TH>
                <TH>Goes to</TH>
                <TH>Restrictions</TH>
                {common && (
                  <TH className="w-px">
                    <span className="sr-only">Actions</span>
                  </TH>
                )}
              </TR>
            </THead>
            <TBody>
              {rows.map((row) => {
                const r = row.view;
                const kind = routeKind(r);
                const limits = restrictions(r);
                return (
                  <TR key={row.at ? row.at.list.concat(row.at.index).join(".") : `${r.env}-${r.hosts.join(",")}`}>
                    <TD>
                      <div className="flex flex-col gap-0.5">
                        {r.hosts.map((h) => (
                          <div key={h}>
                            <span className="flex items-center gap-1.5">
                              {r.basic_auth && <LockIcon className="size-3 shrink-0 text-muted" role="img" aria-label="Password protected" />}
                              <a href={`https://${h}`} target="_blank" rel="noreferrer" className="w-fit rounded-sm font-mono text-xs text-fg hover:underline hover:underline-offset-4 hover:underline">
                                {h}
                              </a>
                            </span>
                            <SiteState check={sites.find((c) => c.host === h.toLowerCase())} />
                          </div>
                        ))}
                      </div>
                    </TD>
                    <TD className="text-muted">
                      {row.envs.length > 0 ? row.envs.join(", ") : <span className="text-faint" title="No environment of this server serves this route">{row.at?.env ? `${row.at.env}, not here` : "Not served here"}</span>}
                    </TD>
                    <TD>
                      <Badge tone={KIND_TONE[kind]}>{kind}</Badge>
                    </TD>
                    <TD>
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs text-fg">
                        <ArrowRightIcon className="size-3 text-faint" aria-hidden />
                        {routeTarget(r)}
                      </span>
                      {r.paths.length > 0 && (
                        <ul className="mt-1 space-y-0.5 font-mono text-[11.5px] text-muted">
                          {r.paths.map((pr) => (
                            <li key={pr.path}>
                              {pr.path} → {pr.to.join(", ")}
                            </li>
                          ))}
                        </ul>
                      )}
                    </TD>
                    <TD className="text-muted">{limits.length > 0 ? limits.join(" · ") : <span className="text-faint">None</span>}</TD>
                    {common && (
                      <TD>
                        {row.at && row.raw ? (
                          <div className="flex items-center justify-end gap-0.5">
                            <EditRouteButton {...common} list={row.at.list} index={row.at.index} raw={row.raw} />
                            <RemoveRouteButton serverId={common.serverId} project={common.project} baseHash={common.baseHash} list={row.at.list} index={row.at.index} hosts={r.hosts} />
                          </div>
                        ) : (
                          <span className="text-xs text-faint" title="A preview's hosts come from its template">Generated</span>
                        )}
                      </TD>
                    )}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
    </Section>
  );
}
