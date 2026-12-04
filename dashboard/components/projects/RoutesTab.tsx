import { ArrowRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import type { RouteView } from "@/contract/types";
import { projectTabHref } from "@/lib/nav-core";
import { routeKind, routeTarget, type RouteKindLabel } from "@/lib/project-view-core";
import type { Placement } from "@/lib/projects-core";

const KIND_TONE: Record<RouteKindLabel, "accent" | "info" | "muted" | "outline"> = { Service: "accent", "Ordered files": "accent", Upstream: "info", Redirect: "muted" };

const restrictions = (r: RouteView): string[] => [
  ...(r.allow.length > 0 ? [`only ${r.allow.join(", ")}`] : []),
  ...(r.certificate ? [`certificate ${r.certificate}`] : []),
  ...(Object.keys(r.headers).length > 0 ? [`${Object.keys(r.headers).length} header${Object.keys(r.headers).length === 1 ? "" : "s"}`] : []),
];

/** The hosts the proxy answers to for this project and where each sends traffic. The file is the source: it is edited in Configuration. */
export function RoutesTab({ placement }: { placement: Placement }) {
  const routes = placement.project.routes;
  const config = projectTabHref(placement.project.name, "config");
  return (
    <Section title="Routes" description={routes.length > 0 ? <>The hosts the proxy of {placement.server.name} answers to for this project. They are declared in <TextLink href={config}>Configuration</TextLink>.</> : undefined}>
      <Card>
        {routes.length === 0 ? (
          <EmptyState
            icon={<ICONS.route />}
            title="No routes"
            description={
              <>
                Nothing of this project is exposed through the proxy yet. Declare a host for an environment in <TextLink href={config}>Configuration</TextLink>.
              </>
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
              </TR>
            </THead>
            <TBody>
              {routes.map((r, i) => {
                const kind = routeKind(r);
                const limits = restrictions(r);
                return (
                  <TR key={`${r.env}-${r.hosts.join(",")}-${i}`}>
                    <TD>
                      <div className="flex flex-col gap-0.5">
                        {r.hosts.map((h) => (
                          <a key={h} href={`https://${h}`} target="_blank" rel="noreferrer" className="w-fit rounded-sm font-mono text-xs text-fg hover:text-accent-text hover:underline">
                            {h}
                          </a>
                        ))}
                      </div>
                    </TD>
                    <TD className="text-muted">{r.env}</TD>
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
                          {r.paths.map((p) => (
                            <li key={p.path}>
                              {p.path} → {p.to.join(", ")}
                            </li>
                          ))}
                        </ul>
                      )}
                    </TD>
                    <TD className="text-muted">{limits.length > 0 ? limits.join(" · ") : <span className="text-faint">None</span>}</TD>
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
