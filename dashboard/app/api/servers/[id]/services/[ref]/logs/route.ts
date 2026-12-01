import { proxyAgentStream } from "@/lib/stream-proxy";

export const dynamic = "force-dynamic";

/** The log of a service's container; `ref` is "project/service@env", one escaped segment. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; ref: string }> }) {
  const { id, ref } = await params;
  return proxyAgentStream(request, id, "GET /v2/services/{ref}/logs", { params: { ref } });
}
