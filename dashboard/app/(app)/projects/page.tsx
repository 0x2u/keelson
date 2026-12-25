import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Allowed } from "@/components/kit/access";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell, UnansweredNotice } from "@/components/kit/unanswered";
import { ProjectList } from "@/components/projects/ProjectList";
import { projectCards } from "@/components/projects/project-model";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, PageHeader } from "@/components/ui/page";
import { ANY_PROJECT } from "@/lib/accounts-core";
import { newProjectHref } from "@/lib/nav-core";
import { loadFleet } from "@/lib/project-data";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Projects" };
export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  await requireSession({ role: "read", project: ANY_PROJECT });
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const { projects, unanswered, snapshots } = await loadFleet();
  const cards = projectCards(projects, now);
  const buildOnly = snapshots.length > 0 && snapshots.every((s) => !s.server.serves);
  const attention = cards.filter((c) => c.state.tone === "danger" || c.state.tone === "warning" || c.stale > 0 || c.issues > 0).length;
  const create = (
    <Allowed role="admin">
      <Button variant="primary" asChild>
        <Link href={newProjectHref()}>
          <PlusIcon /> New project
        </Link>
      </Button>
    </Allowed>
  );
  return (
    <>
      <PageHeader
        title="Projects"
        description={cards.length > 0 ? `${cards.length} project${cards.length === 1 ? "" : "s"}${attention > 0 ? `, ${attention} needing a look first` : ""}.` : undefined}
        actions={create}
      />
      <LiveRefresh slices={["projects", "services", "deployments", "status"]} />
      <PageBody className="space-y-6">
        {cards.length > 0 && <UnansweredNotice servers={unanswered} what="Projects" />}
        {cards.length > 0 ? (
          <ProjectList cards={cards} />
        ) : unanswered.length > 0 ? (
          <Card>
            <CantTell servers={unanswered} what="Projects" />
          </Card>
        ) : (
          <EmptyState
            size="page"
            icon={<ICONS.project />}
            title="No projects yet"
            description={buildOnly ? "The servers here only build: they run no project. Add a server that serves to deploy one." : "Start from a repository, or from an image. Keelson writes the project's file, checks it with you, and deploys."}
            actions={create}
          />
        )}
      </PageBody>
    </>
  );
}
