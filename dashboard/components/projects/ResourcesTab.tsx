import { ServiceStateBadge } from "@/components/kit/status";
import { serviceLink } from "@/components/projects/project-model";
import { Badge } from "@/components/ui/badge";
import { Card, CardList, CardRow } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { RowLink, TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import type { SecretInfo } from "@/contract/types";
import { projectTabHref } from "@/lib/nav-core";
import { resourcesOf } from "@/lib/project-view-core";
import type { FleetProject, Placement } from "@/lib/projects-core";
import { declaredStatus } from "@/lib/secrets-panel-core";

/** What the project owns besides its services: databases, volumes (data that outlives a container), and the secrets it declares. */
export function ResourcesTab({ project, placement, secrets }: { project: FleetProject; placement: Placement; secrets: SecretInfo[] }) {
  const res = resourcesOf(placement);
  const declared = declaredStatus(res.secrets, secrets, placement.project.name);
  const unset = declared.filter((s) => s.scopes.length === 0).length;
  const config = projectTabHref(placement.project.name, "config");
  return (
    <div className="space-y-10">
      <Section title="Databases" description={res.databases.length > 0 ? "Each opens on its service page: backups, restores and its connection." : undefined}>
        <Card>
          {res.databases.length === 0 ? (
            <EmptyState size="row" icon={<ICONS.database />} title="This project has no database." description="A service of kind database adds one." />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Database</TH>
                  <TH>Environment</TH>
                  <TH>Engine</TH>
                  <TH>State</TH>
                </TR>
              </THead>
              <TBody>
                {res.databases.map((d) => (
                  <TR key={`${d.service}@${d.env}`}>
                    <TD>
                      <span className="flex items-center gap-2.5">
                        <ICONS.database className="size-4 text-faint" aria-hidden />
                        <RowLink href={serviceLink(d.ref, project, placement.server.id)}>{d.service}</RowLink>
                      </span>
                    </TD>
                    <TD className="text-muted">{d.env}</TD>
                    <TD>
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-xs text-fg">{d.engine}</span>
                        {d.managed && <Badge tone="outline">managed</Badge>}
                      </span>
                    </TD>
                    <TD>
                      <ServiceStateBadge state={d.state} plain />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </Section>
      <Section title="Volumes" description={res.volumes.length > 0 ? "Named volumes keep their data when containers are replaced." : undefined}>
        <Card>
          {res.volumes.length === 0 ? (
            <EmptyState size="row" icon={<ICONS.disk />} title="This project has no named volume." />
          ) : (
            <CardList className="border-t-0">
              {res.volumes.map((v) => (
                <CardRow key={v}>
                  <ICONS.disk className="size-4 text-faint" aria-hidden />
                  <span className="font-mono text-xs text-fg">{v}</span>
                </CardRow>
              ))}
            </CardList>
          )}
        </Card>
      </Section>
      <Section
        title="Declared secrets"
        description={
          declared.length > 0 ? (
            <>
              Values are write-only. Set them on a service&apos;s page, where the ones that need a redeploy are marked.
              {unset > 0 && <span className="text-warning-text"> {unset} without a value.</span>}
            </>
          ) : undefined
        }
      >
        <Card>
          {declared.length === 0 ? (
            <EmptyState
              size="row"
              icon={<ICONS.secret />}
              title="The project's file declares no secret."
              description={
                <>
                  Declare one under <code className="font-mono text-xs">secrets:</code> in <TextLink href={config}>Configuration</TextLink>.
                </>
              }
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Name</TH>
                  <TH>Has a value in</TH>
                </TR>
              </THead>
              <TBody>
                {declared.map((s) => (
                  <TR key={s.name}>
                    <TD>
                      <span className="flex items-center gap-2.5">
                        <ICONS.secret className="size-4 text-faint" aria-hidden />
                        <span className="font-mono text-xs text-fg">{s.name}</span>
                      </span>
                    </TD>
                    <TD>
                      {s.scopes.length === 0 ? (
                        <Badge tone="warning">Not set</Badge>
                      ) : (
                        <span className="flex flex-wrap gap-1.5">
                          {s.scopes.map((scope) => (
                            <Badge key={scope} tone="outline" className="font-mono font-normal">
                              {scope}
                            </Badge>
                          ))}
                        </span>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </Section>
    </div>
  );
}
