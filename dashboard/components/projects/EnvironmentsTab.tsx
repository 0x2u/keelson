import { LockIcon } from "lucide-react";
import { VersionChip } from "@/components/kit/version";
import { chipOf, elsewhereServer } from "@/components/projects/project-model";
import { CreatePreviewButton, DeletePreviewButton } from "@/components/projects/PreviewControls";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { EXPIRES_SOON_MS, expiryOf } from "@/lib/environment-matrix-core";
import { projectTabHref } from "@/lib/nav-core";
import { previewTemplates } from "@/lib/project-view-core";
import { countServices, environmentState, servingVersion, type FleetProject, type Placement, type ProjectEnvironment } from "@/lib/projects-core";
import { cn } from "@/lib/utils";

const HOST = "rounded-sm font-mono text-xs text-muted hover:text-fg hover:underline";

/** The environments of the project on this server: the declared ones, the templates that generate previews, and the previews that exist, with their expiry. */
export function EnvironmentsTab({ placement, project, now, canDeploy }: { placement: Placement; project: FleetProject; now: number; canDeploy: boolean }) {
  const envs = project.environments.filter((e) => e.server.id === placement.server.id);
  const declared = envs.filter((e) => e.env.kind !== "instance");
  const previews = envs.filter((e) => e.env.kind === "instance");
  const templates = previewTemplates(placement);
  return (
    <div className="space-y-8">
      <Section title="Environments" description={`The running copies of ${project.name} its file declares${project.placements.length > 1 ? `, as ${placement.server.name} holds them` : ""}.`}>
        {declared.length === 0 ? (
          <Card>
            <EmptyState icon={<ICONS.environment />} title="No environment declared" description="Declare one in Configuration: production, staging, or a template that makes a preview per pull request." />
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {declared.map((e) => (
              <EnvironmentCard key={e.env.name} e={e} project={project} placement={placement} now={now} />
            ))}
          </div>
        )}
      </Section>
      <Section
        title="Previews"
        description={templates.length > 0 ? "Copies made from a template, one per pull request or by hand. Each is removed when it expires." : undefined}
        actions={<CreatePreviewButton serverId={placement.server.id} project={project.name} templates={templates} canDeploy={canDeploy} />}
      >
        <Card>
          {previews.length === 0 ? (
            <EmptyState
              icon={<ICONS.preview />}
              title={templates.length === 0 ? "No previews for this project" : "No preview exists"}
              description={
                templates.length === 0 ? (
                  <>
                    This project declares no template: add an environment with <code className="font-mono text-xs">per: pull_request</code> in{" "}
                    <TextLink href={projectTabHref(project.name, "config")}>Configuration</TextLink> to get previews.
                  </>
                ) : (
                  "One is made for each pull request, or by hand with New preview."
                )
              }
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Preview</TH>
                  <TH>State</TH>
                  <TH>Version</TH>
                  <TH>Expires</TH>
                  <TH>
                    <span className="sr-only">Actions</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {previews.map((e) => {
                  const expiry = expiryOf(e.env.expires_at, now);
                  return (
                    <TR key={e.env.name}>
                      <TD>
                        <div className="font-medium text-fg">{e.env.name}</div>
                        {e.env.domain && (
                          <a href={`https://${e.env.domain}`} target="_blank" rel="noreferrer" className={HOST}>
                            {e.env.domain}
                          </a>
                        )}
                        {e.env.template && <div className="text-xs text-faint">from {e.env.template}</div>}
                      </TD>
                      <TD>
                        <StatusBadge view={environmentState(e, now)} />
                      </TD>
                      <TD>{e.env.version ? <VersionChip {...chipOf(e.env.version)} /> : <span className="text-faint">—</span>}</TD>
                      <TD className="whitespace-nowrap">
                        {expiry.at ? (
                          <span className={cn("text-[13px]", expiry.tone === "ok" ? "text-fg" : "text-warning-text")}>
                            <RelativeTime at={expiry.at} future />
                            {expiry.tone === "expired" && " (to be removed)"}
                            {expiry.tone === "soon" && ` (within ${EXPIRES_SOON_MS / 3_600_000} h)`}
                          </span>
                        ) : (
                          <span className="text-muted">Does not expire</span>
                        )}
                      </TD>
                      <TD className="text-right">
                        <DeletePreviewButton serverId={placement.server.id} project={project.name} name={e.env.name} canDeploy={canDeploy} />
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </Card>
      </Section>
    </div>
  );
}

function EnvironmentCard({ e, project, placement, now }: { e: ProjectEnvironment; project: FleetProject; placement: Placement; now: number }) {
  const template = e.env.kind === "template";
  const other = elsewhereServer(project, placement, e.env.name);
  const view = environmentState(e, now);
  const serving = servingVersion(e);
  return (
    <Card data-env={e.env.name} className={cn("flex flex-col", !e.env.enabled && "opacity-70")}>
      <CardHeader
        title={e.env.name}
        description={
          template
            ? `Template: a preview per ${e.env.per === "pull_request" ? "pull request" : (e.env.per ?? "change")}`
            : e.env.from
              ? `Copies ${e.env.from}`
              : undefined
        }
        actions={
          other ? (
            <Badge tone="outline">on {other.name}</Badge>
          ) : template ? (
            <Badge tone="accent">Template</Badge>
          ) : (
            <StatusBadge view={view} />
          )
        }
      />
      <CardBody className="flex flex-1 flex-col gap-3 text-[13px]">
        {other ? (
          <p className="text-muted">
            Runs on{" "}
            {other.id ? <TextLink href={`${projectTabHref(project.name, "environments")}?server=${encodeURIComponent(other.id)}`}>{other.name}</TextLink> : <span className="font-medium text-fg">{other.name}</span>}
            : its state and versions are told there.
          </p>
        ) : template ? (
          <p className="text-muted">
            Generates previews{e.env.ttl_seconds ? `, kept ${Math.round(e.env.ttl_seconds / 3600)} h without a deployment` : ""}
            {e.env.max ? `, at most ${e.env.max}` : ""}.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-faint">Serving</span>
            {serving === null ? <span className="text-muted">Nothing deployed</span> : serving.includes(", ") ? <span className="font-mono text-xs text-fg">{serving}</span> : <VersionChip {...chipOf(serving)} />}
          </div>
        )}
        {view.warning && !other && <p className="text-xs text-warning-text">{view.warning}</p>}
        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t pt-3">
          {e.env.hosts.length > 0 ? (
            e.env.hosts.map((h) => (
              <a key={h} href={`https://${h}`} target="_blank" rel="noreferrer" className={HOST}>
                {h}
              </a>
            ))
          ) : (
            <span className="text-xs text-faint">No host</span>
          )}
          <span className="ml-auto flex items-center gap-2">
            {e.env.gate === "manual" && (
              <Badge tone="outline">
                <LockIcon aria-hidden /> {(e.env.approvals ?? 1) > 1 ? `${e.env.approvals} approvals` : "Approval"}
              </Badge>
            )}
            {!e.env.enabled && <Badge>Disabled</Badge>}
            <span className="text-xs text-faint">
              {countServices(e.env.services.map((name) => ({ kind: placement.project.services.find((s) => s.service === name)?.kind ?? "container" })))}
            </span>
          </span>
        </div>
      </CardBody>
    </Card>
  );
}
