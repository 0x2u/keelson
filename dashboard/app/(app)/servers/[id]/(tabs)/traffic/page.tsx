import { CloudOffIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { TrafficSkeleton, TrafficView } from "@/components/traffic/TrafficView";
import { Callout } from "@/components/ui/feedback";
import { PageBody } from "@/components/ui/page";
import { entityMetadata } from "@/lib/metadata";
import { serverTabHref } from "@/lib/nav-core";
import { serverSnapshot, serverTraffic } from "@/lib/server-data";
import { requireSession } from "@/lib/session";
import { parseTrafficRange } from "@/lib/traffic-core";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Traffic", server.name);
}

/** What the proxy of the server served, host by host, from its access log. */
export default async function ServerTrafficPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ range?: string | string[] }> }) {
  await requireSession({ role: "read" });
  const [{ id }, { range: rawRange }] = await Promise.all([params, searchParams]);
  const snapshot = await serverSnapshot(id);
  if (snapshot.reach !== "up") {
    return (
      <Callout tone="warning" icon={<CloudOffIcon />} title="The agent does not answer">
        {snapshot.error ?? "No answer."} The traffic can be read again once it does.
      </Callout>
    );
  }
  const range = parseTrafficRange(rawRange);
  return (
    <PageBody>
      <Suspense key={range} fallback={<TrafficSkeleton />}>
        <TrafficView
          traffic={serverTraffic(id, range)}
          range={range}
          href={(r) => `${serverTabHref(id, "traffic")}?range=${r}`}
          hosts
          description="Every request the proxy answered, by host: how many, how many failed on the server's side, how long they took."
        />
      </Suspense>
    </PageBody>
  );
}
