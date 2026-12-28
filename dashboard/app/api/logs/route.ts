import { ANY_PROJECT } from "@/lib/accounts-core";
import { eventStream } from "@/lib/event-stream";
import { peekSnapshots } from "@/lib/fleet-cache";
import { sseFrame } from "@/lib/fleet-cache-core";
import { logHub } from "@/lib/log-hub";
import { parseLogShow, shownIn } from "@/lib/log-show-core";
import { logSources } from "@/lib/monitoring-core";
import { sessionAccount, sessionSignal } from "@/lib/session";
import { visibleFleet } from "@/lib/visible-core";

export const dynamic = "force-dynamic";

/** How often what runs is looked at again: a service that was just deployed joins, one that is gone leaves. */
const SYNC_MS = 5_000;

/** The logs of the services the account sees, as one: every server's, or those of `?server=`; `?show=` chooses their output, their visits or both. Each line says its service. */
export async function GET(request: Request) {
  const account = await sessionAccount({ role: "read", project: ANY_PROJECT });
  if (!account) return Response.json({ error: "unauthorized" }, { status: 401 });
  const query = new URL(request.url).searchParams;
  const server = query.get("server") ?? undefined;
  const show = parseLogShow(query.get("show"));

  return eventStream(request, await sessionSignal(request.signal), ({ send, behind }) => {
    const followed = new Map<string, () => void>();
    const sync = () => {
      const running = logSources(visibleFleet(account, peekSnapshots()), server).sources;
      const sources = show === "visits" ? running.filter((s) => s.visits) : running;
      const wanted = new Set(sources.map((s) => s.key));
      for (const [key, leave] of followed) {
        if (wanted.has(key)) continue;
        leave();
        followed.delete(key);
      }
      for (const s of sources) {
        if (followed.has(s.key)) continue;
        followed.set(
          s.key,
          logHub().follow(
            s.server,
            s.ref,
            (line) => {
              if (!behind() && shownIn(show, line)) send(sseFrame("log", { ...line, source: s.label }));
            },
            s.visits ? show : "output",
          ),
        );
      }
    };
    sync();
    const timer = setInterval(sync, SYNC_MS);
    return () => {
      clearInterval(timer);
      for (const leave of followed.values()) leave();
    };
  });
}
