import { proxyAgentStream } from "@/lib/stream-proxy";

export const dynamic = "force-dynamic";

/** The log of a deployment: the lines so far, then the new ones until it is over. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; depId: string }> }) {
  const { id, depId } = await params;
  return proxyAgentStream(request, id, "GET /v2/deployments/{id}/events", { params: { id: depId } });
}
