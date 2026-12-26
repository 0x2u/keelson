import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CantTell } from "@/components/kit/unanswered";
import { StartImageScan, StartImageUpdates, StopImageScan, StopImageUpdates } from "@/components/servers/ImageScanSwitch";
import { ImageFindings, ImageScanList } from "@/components/servers/ImageScans";
import { ImageUpdateList } from "@/components/servers/ImageUpdateList";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section } from "@/components/ui/page";
import { AgentError } from "@/lib/agent-core";
import { imagesProblem, parseImageSelection, scansDescription } from "@/lib/image-scan-core";
import { updatesDescription } from "@/lib/image-updates-core";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { serverConfig, serverImage, serverImages, serverImageUpdates, serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Images", server.name);
}

/**
 * The images that run on this server: their known vulnerabilities and the updates they have. The agent looks for either once the
 * server's file asks for it; this page turns that on, and says what to update.
 */
export default async function ServerImagesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read" });
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const snapshot = await serverSnapshot(id);
  if (!canRunServices(snapshot.server)) redirect(serverHref(id));
  if (snapshot.reach !== "up") {
    return (
      <Section title="Images">
        <Card>
          <CantTell servers={[{ id, name: snapshot.server.name, reason: snapshot.error }]} what="The images it runs" />
        </Card>
      </Section>
    );
  }
  const selection = parseImageSelection(query);
  const [scans, updates, config, open] = await Promise.all([
    serverImages(id).then(
      (data) => ({ data }),
      (err: unknown) => ({ problem: err instanceof AgentError ? imagesProblem(err.status, err.message) : imagesProblem(undefined, "Unexpected error talking to the agent.") }),
    ),
    serverImageUpdates(id),
    serverConfig(id),
    selection.id ? serverImage(id, selection.id) : undefined,
  ]);
  if ("problem" in scans) {
    return (
      <Section title="Images">
        <Callout tone="warning" title={scans.problem.title}>
          {scans.problem.text}
        </Callout>
      </Section>
    );
  }
  const { data } = scans;
  const baseHash = config.data?.hash;
  const canDeploy = snapshot.server.canDeploy;
  const unreadable = <span className="text-[13px] text-muted">The server&apos;s file could not be read just now. Reload the page to try again.</span>;
  return (
    <PageBody>
      {/* An agent from before the search answers "not found": the section is not there for it. */}
      {updates.error === undefined ? (
        <Section title="Updates" description={updates.data.enabled ? updatesDescription(updates.data) : undefined} actions={updates.data.enabled && baseHash && <StopImageUpdates serverId={id} baseHash={baseHash} canDeploy={canDeploy} />}>
          {updates.data.enabled ? (
            <ImageUpdateList items={updates.data.items} serverId={id} canDeploy={canDeploy} />
          ) : (
            <div className="grid gap-4">
              {/* The images of the services that update themselves are looked at all the same. */}
              {updates.data.items.length > 0 && <ImageUpdateList items={updates.data.items} serverId={id} canDeploy={canDeploy} />}
              <Card>
                <EmptyState
                  title="Updates are not looked for"
                  description="Keelson can ask the registries of the images that run here, once a day, whether a tag was built again or a later version is out. It only tells you: a service changes by itself only if you turn that on for it."
                  actions={baseHash ? <StartImageUpdates serverId={id} baseHash={baseHash} canDeploy={canDeploy} /> : unreadable}
                />
              </Card>
            </div>
          )}
        </Section>
      ) : (
        updates.error !== "not found" && (
          <Callout tone="warning" title="The updates of the images could not be read">
            {updates.error}
          </Callout>
        )
      )}
      {data.enabled ? (
        <Section title="Vulnerabilities" description={scansDescription(data)} actions={baseHash && <StopImageScan serverId={id} baseHash={baseHash} canDeploy={canDeploy} />}>
          <div className="grid gap-4">
            {data.problem && (
              <Callout tone="warning" title="No image can be scanned at the moment">
                {data.problem}. It is tried again every hour.
              </Callout>
            )}
            {data.items.length === 0 ? (
              <Card>
                <EmptyState icon={<ICONS.container />} title="No image yet" description="The images of the containers that run here are listed within a minute." />
              </Card>
            ) : (
              <ImageScanList serverId={id} items={data.items} open={selection.id} />
            )}
          </div>
        </Section>
      ) : (
        <Section title="Vulnerabilities">
          <Card>
            <EmptyState
              title="The images are not scanned"
              description={
                <>
                  Keelson can look for known vulnerabilities in the images that run here, and say which ones to update. It only reports: no service is stopped or changed. It needs about 5 GB of free disk for the database of
                  vulnerabilities, which {data.scanner} downloads once a day. The scan itself runs without network access.
                </>
              }
              actions={baseHash ? <StartImageScan serverId={id} baseHash={baseHash} canDeploy={canDeploy} /> : unreadable}
            />
          </Card>
        </Section>
      )}
      {open &&
        (open.error !== undefined ? (
          <Callout tone="warning" title="This image could not be read">
            {open.error === "not found" ? "No container runs it any more." : open.error}
          </Callout>
        ) : (
          <ImageFindings serverId={id} result={open.data} selection={selection} canDeploy={canDeploy} />
        ))}
    </PageBody>
  );
}
