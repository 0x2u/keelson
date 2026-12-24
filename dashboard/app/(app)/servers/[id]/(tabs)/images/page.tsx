import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CantTell } from "@/components/kit/unanswered";
import { StartImageScan, StopImageScan } from "@/components/servers/ImageScanSwitch";
import { ImageFindings, ImageScanList } from "@/components/servers/ImageScans";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section } from "@/components/ui/page";
import { AgentError } from "@/lib/agent-core";
import { imagesProblem, parseImageSelection, scansDescription } from "@/lib/image-scan-core";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { serverConfig, serverImage, serverImages, serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Images", server.name);
}

/**
 * The known vulnerabilities of the images that run on this server. The agent looks for them once the server's file asks for it;
 * this page turns that on, and says what to update.
 */
export default async function ServerImagesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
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
  const [scans, config, open] = await Promise.all([
    serverImages(id).then(
      (data) => ({ data }),
      (err: unknown) => ({ problem: err instanceof AgentError ? imagesProblem(err.status, err.message) : imagesProblem(undefined, "Unexpected error talking to the agent.") }),
    ),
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
  if (!data.enabled) {
    return (
      <Section title="Images">
        <Card>
          <EmptyState
            icon={<ICONS.container />}
            title="The images are not scanned"
            description={
              <>
                Keelson can look for known vulnerabilities in the images that run here, and say which ones to update. It only reports: no service is stopped or changed. It needs about 5 GB of free disk for the database of
                vulnerabilities, which {data.scanner} downloads once a day. The scan itself runs without network access.
              </>
            }
            actions={baseHash ? <StartImageScan serverId={id} baseHash={baseHash} canDeploy={canDeploy} /> : <span className="text-[13px] text-muted">The server&apos;s file could not be read just now. Reload the page to try again.</span>}
          />
        </Card>
      </Section>
    );
  }
  return (
    <PageBody>
      <Section title="Images" description={scansDescription(data)} actions={baseHash && <StopImageScan serverId={id} baseHash={baseHash} canDeploy={canDeploy} />}>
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
      {open &&
        (open.error !== undefined ? (
          <Callout tone="warning" title="This image could not be read">
            {open.error === "not found" ? "No container runs it any more." : open.error}
          </Callout>
        ) : (
          <ImageFindings serverId={id} result={open.data} selection={selection} />
        ))}
    </PageBody>
  );
}
