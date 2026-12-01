import { CreatePreviewButton, DeletePreviewButton } from "@/components/projects/PreviewControls";
import { PageSection, TableCard } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPIRES_SOON_MS, expiryOf } from "@/lib/environment-matrix-core";
import { previewTemplates } from "@/lib/project-view-core";
import { environmentState, servingVersion, type FleetProject, type Placement, type ProjectEnvironment } from "@/lib/projects-core";
import { shortRef } from "@/lib/format";

const notes = (env: ProjectEnvironment["env"]): string[] => [
  ...(env.kind === "template" ? [`Template: a preview per ${env.per === "pull_request" ? "pull request" : (env.per ?? "change")}`] : []),
  ...(env.gate === "manual" ? ["Deployments wait for approval"] : []),
  ...(!env.enabled ? ["Disabled"] : []),
];

/** The environments of the project on this server: the declared ones, the templates that generate previews, and the previews that exist, with their expiry. */
export function EnvironmentsTab({ placement, project, now, canDeploy }: { placement: Placement; project: FleetProject; now: number; canDeploy: boolean }) {
  const envs = project.environments.filter((e) => e.server.id === placement.server.id);
  const declared = envs.filter((e) => e.env.kind !== "instance");
  const previews = envs.filter((e) => e.env.kind === "instance");
  const templates = previewTemplates(placement);
  return (
    <div className="space-y-10">
      <div>
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Environment</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Serving</TableHead>
                <TableHead className="hidden md:table-cell">Hosts</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {declared.map((e) => {
                const view = environmentState(e, now);
                return (
                  <TableRow key={e.env.name}>
                    <TableCell>
                      <span className="font-medium">{e.env.name}</span>
                      {notes(e.env).length > 0 && <p className="text-xs text-muted-foreground">{notes(e.env).join(" · ")}</p>}
                    </TableCell>
                    <TableCell>
                      <StatusBadge view={view} />
                      {view.warning && <p className="mt-0.5 text-xs text-warning-text">{view.warning}</p>}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {e.env.kind === "template" ? (
                        <span className="font-sans text-muted-foreground">
                          Generates previews{e.env.ttl_seconds ? `, kept ${Math.round(e.env.ttl_seconds / 3600)} h without a deployment` : ""}
                          {e.env.max ? `, at most ${e.env.max}` : ""}
                        </span>
                      ) : (
                        (servingVersion(e) ?? null) !== null ? (
                          shortRef(servingVersion(e) as string)
                        ) : (
                          <span className="font-sans text-muted-foreground">Nothing deployed</span>
                        )
                      )}
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell">{e.env.hosts.join(", ") || <span className="font-sans text-muted-foreground">None</span>}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableCard>
      </div>
      <PageSection title="Previews" action={<CreatePreviewButton serverId={placement.server.id} project={project.name} templates={templates} canDeploy={canDeploy} />}>
        {previews.length === 0 ? (
          <p className="text-sm text-muted-foreground">{templates.length === 0 ? "This project declares no template: add an environment with per: pull_request to get previews." : "No preview exists. One is made for each pull request, or by hand."}</p>
        ) : (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Preview</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {previews.map((e) => {
                  const expiry = expiryOf(e.env.expires_at, now);
                  return (
                    <TableRow key={e.env.name}>
                      <TableCell>
                        <span className="font-medium">{e.env.name}</span>
                        {e.env.domain && <p className="font-mono text-xs text-muted-foreground">{e.env.domain}</p>}
                      </TableCell>
                      <TableCell>
                        <StatusBadge view={environmentState(e, now)} />
                      </TableCell>
                      <TableCell className="font-mono text-xs">{e.env.version ? shortRef(e.env.version) : "—"}</TableCell>
                      <TableCell>
                        {expiry.at ? (
                          <span className={expiry.tone === "ok" ? "" : "text-warning-text"}>
                            <RelativeTime at={expiry.at} future />
                            {expiry.tone === "expired" && " (to be removed)"}
                            {expiry.tone === "soon" && ` (within ${EXPIRES_SOON_MS / 3_600_000} h)`}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Does not expire</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <DeletePreviewButton serverId={placement.server.id} project={project.name} name={e.env.name} canDeploy={canDeploy} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </PageSection>
    </div>
  );
}
