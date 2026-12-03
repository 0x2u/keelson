import { DeploymentBadge } from "@/components/kit/status";
import { VersionChip } from "@/components/kit/version";
import { chipOf } from "@/components/projects/project-model";
import { Card, CardFooter } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { RowLink, TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { DeploymentSummary } from "@/contract/types";
import { triggerLabel } from "@/lib/labels-core";
import { activityHref, deploymentHref } from "@/lib/nav-core";

const at = (d: DeploymentSummary): string => d.finished_at ?? d.started_at ?? d.created_at;

/** The latest deployments of the project on this server, newest first; the whole history, with everything else that happened, is in Activity. */
export function ActivityTab({ project, serverId, deployments }: { project: string; serverId?: string; deployments: DeploymentSummary[] }) {
  const all = activityHref({ project });
  const sorted = [...deployments].sort((a, b) => at(b).localeCompare(at(a)));
  return (
    <Section title="Latest deployments" description={sorted.length > 0 ? "Newest first. Each opens its steps and its log." : undefined}>
      <Card>
        {sorted.length === 0 ? (
          <EmptyState
            icon={<ICONS.deployment />}
            title="Nothing deployed yet"
            description={
              <>
                Deployments of {project} appear here as they start. <TextLink href={all}>Everything that happened to {project}</TextLink>
              </>
            }
          />
        ) : (
          <>
            <Table>
              <THead>
                <TR>
                  <TH>Service</TH>
                  <TH>Version</TH>
                  <TH>Status</TH>
                  <TH className="hidden sm:table-cell">Started by</TH>
                  <TH className="text-right">When</TH>
                </TR>
              </THead>
              <TBody>
                {sorted.map((d) => (
                  <TR key={d.id}>
                    <TD>
                      <RowLink href={deploymentHref(d.id, serverId)}>
                        {d.service}
                        {d.env !== "production" && <span className="font-normal text-muted"> ({d.env})</span>}
                      </RowLink>
                    </TD>
                    <TD>
                      <VersionChip {...chipOf(d.version)} />
                    </TD>
                    <TD>
                      <DeploymentBadge status={d.status} waitingFor={d.waiting_for} trigger={d.trigger} version={d.version} />
                    </TD>
                    <TD className="hidden text-muted sm:table-cell">
                      {triggerLabel(d.trigger)}
                      {d.actor ? ` · ${d.actor}` : ""}
                    </TD>
                    <TD className="text-right whitespace-nowrap">
                      <RelativeTime at={at(d)} className="relative z-10 text-xs text-muted" />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <CardFooter className="justify-start">
              <TextLink href={all} className="inline-flex items-center gap-1 text-[13px]">
                Everything that happened to {project}
              </TextLink>
            </CardFooter>
          </>
        )}
      </Card>
    </Section>
  );
}
