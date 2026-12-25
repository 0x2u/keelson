import type { Metadata } from "next";
import { ServerConfigPanel } from "@/components/config/ConfigPanels";
import { LoadError } from "@/components/kit/errors";
import { ServerHeader } from "@/components/servers/ServerHeader";
import { PageBody, Section } from "@/components/ui/page";
import { loadServer } from "@/lib/data";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { serverConfigFile, serverConfigVersions } from "@/lib/server-config-data";
import { serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Configuration", loadServer(id).name);
}

/** The server's own file (server.yaml): its platform, proxy, connections and notification channels, as text, with its versions. */
export default async function ServerConfigPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  const [snapshot, file, versions] = await Promise.all([serverSnapshot(id), serverConfigFile(id), serverConfigVersions(id)]);

  return (
    <>
      <ServerHeader serverId={id} />
      <PageBody>
        {file.error !== undefined ? (
          <LoadError title="Could not load the server's file" back={{ href: serverHref(id), label: "Back to the server" }}>
            {file.error}
          </LoadError>
        ) : (
          <Section
            title="The server's file"
            description="The platform, the proxy, the connections and the notification channels of this server. Each project's file has its own editor, in the project."
          >
            {/* A server that does not deploy shows the file and offers no save. */}
            <ServerConfigPanel serverId={id} doc={file.data} versions={versions.data ?? []} versionsError={versions.error} canEdit={snapshot.server.canDeploy} />
          </Section>
        )}
      </PageBody>
    </>
  );
}
