import type { Metadata } from "next";
import { ContainersTable } from "@/components/servers/containers/ContainersTable";
import { CantTell, UnansweredNotice } from "@/components/kit/unanswered";
import { Card } from "@/components/ui/card";
import { entityMetadata } from "@/lib/metadata";
import { serverServices } from "@/lib/server-containers-core";
import { serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Services", server.name);
}

/** What stays up on the server: the services its projects' files place on it, and the containers no file declares. Jobs, which come and go, have their own page. Reads the snapshot and nothing else. */
export default async function ContainersPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  if (snapshot.reach !== "up" && snapshot.projects.length === 0) {
    return (
      <Card>
        <CantTell servers={[{ id, name: snapshot.server.name, reason: snapshot.error }]} what="Its services" />
      </Card>
    );
  }
  const unanswered = snapshot.reach === "down" ? [{ id, name: snapshot.server.name, reason: snapshot.error }] : [];
  return (
    <div className="space-y-6">
      <UnansweredNotice servers={unanswered} what="What it last said is shown" />
      <ContainersTable serverId={id} services={serverServices(snapshot.projects)} observed={snapshot.observed} />
    </div>
  );
}
