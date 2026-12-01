import type { Metadata } from "next";
import { LoadError } from "@/components/LoadError";
import { TableCard } from "@/components/layout";
import { Section } from "@/components/servers/ledger";
import { PageHeader } from "@/components/page-header";
import { ServerConfigEditor } from "@/components/servers/config/ServerConfigEditor";
import { ServerConfigVersions } from "@/components/servers/config/ServerConfigVersions";
import { Notice } from "@/components/states";
import { loadServer } from "@/lib/data";
import { entityMetadata } from "@/lib/metadata";
import { serverCrumbs, serverHref } from "@/lib/nav-core";
import { fileState, versionRows } from "@/lib/project-config-core";
import { serverConfigFile, serverConfigVersions } from "@/lib/server-config-data";
import { serverSnapshot } from "@/lib/server-data";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Configuration", loadServer(id).name);
}

/** The server's own file (server.yaml): its platform, proxy, connections and notification channels, as text, with its versions. */
export default async function ServerConfigPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const server = loadServer(id);
  const [snapshot, file, versions] = await Promise.all([serverSnapshot(id), serverConfigFile(id), serverConfigVersions(id)]);
  const crumbs = serverCrumbs(server, { label: "Configuration" });
  const header = <PageHeader breadcrumbs={crumbs} title="Configuration" description="The server's own file: the platform, the proxy, the connections and the notification channels of this server. The projects' files have their own editor, in each project." />;

  if (file.error !== undefined) {
    return (
      <>
        {header}
        <LoadError title="Could not load the server's file" back={{ href: serverHref(id), label: "Back to the server" }}>
          {file.error}
        </LoadError>
      </>
    );
  }

  const doc = file.data;
  const state = fileState(doc);
  // A server that does not deploy shows the file and offers no save.
  const canEdit = snapshot.server.canDeploy;

  return (
    <>
      {header}
      <div className="space-y-8">
        {state.kind === "refused" && (
          <Notice tone="warning" title="The file on disk is not in force">
            {state.error} The agent keeps running the last good version until the file is valid again.
          </Notice>
        )}
        <ServerConfigEditor key={doc.hash} serverId={id} content={doc.content} hash={doc.hash} modifiedAt={doc.modified_at} loadedIssues={doc.issues} canEdit={canEdit} />
        <Section title="Versions">
          {versions.error !== undefined ? (
            <Notice title="Could not load the versions">{versions.error}</Notice>
          ) : (
            <TableCard>
              <ServerConfigVersions serverId={id} versions={versionRows(versions.data, doc.hash)} currentContent={doc.content} baseHash={doc.hash} canEdit={canEdit} />
            </TableCard>
          )}
        </Section>
      </div>
    </>
  );
}
