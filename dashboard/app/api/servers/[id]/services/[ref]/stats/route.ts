import { proxyAgentStream } from "@/lib/stream-proxy";

export const dynamic = "force-dynamic";

/** The live resource readings of a service's container. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; ref: string }> }) {
  const { id, ref } = await params;
  return proxyAgentStream(request, id, "GET /v2/services/{ref}/stats/stream", { params: { ref } });
}
