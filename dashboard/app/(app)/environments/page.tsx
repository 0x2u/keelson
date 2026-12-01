import type { Metadata } from "next";
import { CantTell, UnansweredNotice } from "@/components/fleet/Unreachable";
import { EnvironmentMatrix } from "@/components/environment/EnvironmentMatrix";
import { PreviewTable } from "@/components/environment/PreviewTable";
import { PageSection } from "@/components/layout";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/states";
import { environmentMatrix, narrowTo, previewRows } from "@/lib/environment-matrix-core";
import { loadFleet } from "@/lib/project-data";

export const metadata: Metadata = { title: "Environments" };
export const dynamic = "force-dynamic";

export default async function EnvironmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).project;
  const only = Array.isArray(raw) ? raw[0] : raw;
  const generatedAt = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const fleet = await loadFleet();
  const projects = narrowTo(fleet.projects, only);
  const matrix = environmentMatrix(projects);
  const previews = previewRows(projects, generatedAt);
  const canDeploy = Object.fromEntries(fleet.snapshots.map((s) => [s.server.id, s.server.canDeploy]));

  return (
    <>
      <PageHeader title="Environments" description={matrix.drifted > 0 ? `${matrix.drifted} drifted from production.` : undefined} />
      <LiveRefresh generatedAt={generatedAt} slices={["projects", "services", "deployments"]} />
      <div className="space-y-8">
        <UnansweredNotice servers={fleet.unanswered} what="Environments" />
        {matrix.rows.length === 0 && previews.length === 0 ? (
          fleet.unanswered.length > 0 ? (
            <CantTell servers={fleet.unanswered} what="Environments" />
          ) : (
            <EmptyState title="Nothing runs yet">
              {only ? `${only} has no deployed service.` : "Create a project and deploy it: its environments show here, side by side."}
            </EmptyState>
          )
        ) : (
          <>
            {matrix.rows.length > 0 && <EnvironmentMatrix matrix={matrix} canDeploy={canDeploy} />}
            {previews.length > 0 && (
              <PageSection title="Previews">
                <PreviewTable rows={previews} now={generatedAt} canDeploy={canDeploy} />
              </PageSection>
            )}
          </>
        )}
      </div>
    </>
  );
}
