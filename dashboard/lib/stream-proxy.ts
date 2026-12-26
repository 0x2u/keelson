import "server-only";
import { ANY_PROJECT, maySee } from "@/lib/accounts-core";
import { agentFor, type StreamKey, type StreamOptions } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { parseRef } from "@/lib/api-v1-core";
import { sessionAccount, sessionSignal } from "@/lib/session";
import { getCredentials, type ServerCredentials } from "@/lib/servers";

/** The query parameters of each stream that may pass through from the browser: nothing else reaches the agent. */
const ALLOWED_QUERY: Record<StreamKey, readonly string[]> = {
  "GET /v2/events": ["project", "service", "env"],
  "GET /v2/services/{ref}/logs": ["tail", "since", "stream", "replica"],
  "GET /v2/services/{ref}/stats/stream": ["replica"],
  "GET /v2/deployments/{id}/events": ["after"],
};

function json(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

/** The project a stream is about, by what its address names; none for the events of a whole server. */
async function projectOf(server: ServerCredentials, params: Record<string, string>): Promise<string | undefined> {
  if (params.ref !== undefined) return parseRef(params.ref)?.project;
  if (params.id !== undefined) return (await agentFor(server).get("GET /v2/deployments/{id}", { params: { id: params.id }, fresh: true })).project;
  return undefined;
}

/**
 * Proxies a Server-Sent Events stream from an agent to the browser. The browser never learns the agent's address or any
 * credential: it only talks to this dashboard, with its session cookie. Closing the browser tab aborts the upstream request
 * through request.signal, and a browser that reconnects resumes with the Last-Event-ID it saw, which is passed on.
 */
export async function proxyAgentStream<K extends StreamKey>(request: Request, serverId: string, key: K, opts: Pick<StreamOptions<K>, "params">): Promise<Response> {
  const account = await sessionAccount({ role: "read", project: ANY_PROJECT });
  if (!account) return json(401, "unauthorized");
  const server = getCredentials(serverId);
  if (!server) return json(404, "server not found");

  const query: Record<string, string> = {};
  const incoming = new URL(request.url).searchParams;
  for (const name of ALLOWED_QUERY[key]) {
    const value = incoming.get(name);
    if (value !== null) query[name] = value;
  }
  const lastEventId = request.headers.get("last-event-id") ?? undefined;

  try {
    // An account held to some projects follows those: a stream of anything else is as unknown to it as one that does not exist.
    if (account.projects !== null) {
      const project = await projectOf(server, (opts.params ?? {}) as Record<string, string>);
      if (project === undefined || !maySee(account, project)) return json(404, "not found");
    }
    const signal = await sessionSignal(request.signal);
    const upstream = await agentFor(server).stream(key, { ...opts, query, lastEventId, signal } as unknown as StreamOptions<K>);
    // undici and the DOM declare the same web stream with different types.
    const body = upstream.body as unknown as ReadableStream<Uint8Array>;
    return new Response(body, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no", // keep a reverse proxy from buffering the stream
      },
    });
  } catch (err) {
    // Client mistakes (unknown service, bad name) keep their meaning; anything else is a bad gateway.
    if (err instanceof AgentError) return json(err.status === 404 || err.status === 400 ? err.status : 502, err.message);
    return json(502, "unexpected error talking to the agent");
  }
}
