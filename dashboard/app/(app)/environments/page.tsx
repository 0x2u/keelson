import type { Metadata } from "next";
import Link from "next/link";
import { EnvironmentMatrix } from "@/components/environment/EnvironmentMatrix";
import { PreviewTable } from "@/components/environment/PreviewTable";
import { Allowed } from "@/components/kit/access";
import { LastChanges, SitesNow } from "@/components/kit/beside";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell, UnansweredNotice } from "@/components/kit/unanswered";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, PageHeader, Section, WithAside } from "@/components/ui/page";
import { PillLinks } from "@/components/ui/tabs";
import { ANY_PROJECT } from "@/lib/accounts-core";
import { consoleData } from "@/lib/console";
import { consoleUnits } from "@/lib/console-core";
import { environmentMatrix, narrowTo, previewRows } from "@/lib/environment-matrix-core";
import { environmentsHref } from "@/lib/nav-core";
import { loadFleet } from "@/lib/project-data";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Environments" };
export const dynamic = "force-dynamic";

export default async function EnvironmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const account = await requireSession({ role: "read", project: ANY_PROJECT });
  const raw = (await searchParams).project;
  const only = Array.isArray(raw) ? raw[0] : raw;
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const fleet = await loadFleet();
  const projects = narrowTo(fleet.projects, only);
  const matrix = environmentMatrix(projects);
  const previews = previewRows(projects, now);
  const canDeploy = Object.fromEntries(fleet.snapshots.map((s) => [s.server.id, s.server.canDeploy]));
  const names = [...new Set(fleet.projects.map((p) => p.name))].sort((a, b) => a.localeCompare(b));
  const { commits } = await consoleData(fleet.snapshots, now);
  const units = new Map(consoleUnits(fleet.snapshots, [], false, commits).map((u) => [u.key, u]));
  const body = (
    <PageBody>
      {names.length > 1 && (
        <PillLinks label="Project" className="max-w-full" items={[{ href: environmentsHref(), label: "All projects", active: only === undefined }, ...names.map((n) => ({ href: environmentsHref(n), label: n, active: only === n }))]} />
      )}
      <UnansweredNotice servers={fleet.unanswered} what="Environments" />
      {matrix.rows.length === 0 && previews.length === 0 ? (
        fleet.unanswered.length > 0 ? (
          <Card>
            <CantTell servers={fleet.unanswered} what="Environments" />
          </Card>
        ) : (
          <EmptyState
            size="page"
            icon={<ICONS.environment />}
            title="Nothing runs yet"
            description={only ? `${only} has no deployed service.` : "Create a project and deploy it: its environments show here, side by side."}
            actions={
              !only && (
                <Allowed role="admin">
                  <Button variant="primary" asChild>
                    <Link href="/projects/new">New project</Link>
                  </Button>
                </Allowed>
              )
            }
          />
        )
      ) : (
        <>
          {matrix.rows.length > 0 && (
            <Section title="What runs where">
              <EnvironmentMatrix matrix={matrix} units={units} canDeploy={canDeploy} />
            </Section>
          )}
          {previews.length > 0 && (
            <Section title="Previews" description="Environments made for a pull request. The first to expire are on top.">
              <PreviewTable rows={previews} now={now} canDeploy={canDeploy} />
            </Section>
          )}
        </>
      )}
    </PageBody>
  );

  return (
    <>
      <LiveRefresh slices={["projects", "services", "deployments"]} />
      <PageHeader
        title="Environments"
        status={matrix.drifted > 0 ? <Badge tone="warning">{matrix.drifted} drifted from production</Badge> : matrix.rows.length > 0 ? <Badge tone="success">In line with production</Badge> : undefined}
        description="Which version runs where. A cell that differs from production offers the promotion that would align it."
      />
      {matrix.rows.length === 0 ? (
        body
      ) : (
        <WithAside
          aside={
            <>
              <LastChanges snapshots={fleet.snapshots} now={now} about={only === undefined ? undefined : (r) => r.project === only} />
              <SitesNow snapshots={fleet.snapshots} limited={account.projects !== null} project={only} />
            </>
          }
        >
          {body}
        </WithAside>
      )}
    </>
  );
}
