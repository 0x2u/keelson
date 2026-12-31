import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HeaderActions } from "@/components/service/header-actions";
import { serviceTabHref } from "@/components/service/nav";
import { LogSearch } from "@/components/service/LogSearch";
import { ReplicaPills } from "@/components/service/Replicas";
import { PastLogList, PastLogView } from "@/components/service/PastLogs";
import { servicePage } from "@/components/service/service-page";
import { ServiceLive } from "@/components/service/ServiceLive";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section, TextLink } from "@/components/ui/page";
import { AgentError, refKey } from "@/lib/agent-core";
import { load } from "@/lib/data";
import { logSearchProblem, logSearchQuery, parseLogSearch } from "@/lib/log-search-core";
import { PAST_LINES, parsePastLog, pastLogsProblem } from "@/lib/past-logs-core";
import { loadServiceDeployments } from "@/lib/project-data";
import { parseReplica } from "@/lib/replicas-core";
import { serverAgent } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `Logs · ${service} · ${project}` };
}

/** The search through every log, the log of the container that serves, as it is written, then those of the containers that deployments replaced; opening one of these puts it first. */
export default async function ServiceLogsPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return servicePage(params, searchParams, "logs", async (ctx) => {
    const { query, serverId, view, ref } = ctx;
    if (view.kind !== "container") notFound();
    const agent = serverAgent(serverId);
    const selection = parsePastLog(query);
    const search = parseLogSearch(query);
    const at = { params: { ref: refKey(ref) } };
    const [deployments, list, open, found] = await Promise.all([
      loadServiceDeployments(serverId, ref),
      agent.get("GET /v2/services/{ref}/logs/past", at).then(
        (data) => ({ items: data.items }),
        (err: unknown) => ({ problem: err instanceof AgentError ? pastLogsProblem(err.status, err.message) : pastLogsProblem(undefined, "Unexpected error talking to the agent.") }),
      ),
      selection.id
        ? load(
            agent.get("GET /v2/services/{ref}/logs/past/{id}", {
              params: { ...at.params, id: selection.id },
              query: { limit: PAST_LINES, ...(selection.text ? { q: selection.text } : {}), ...(selection.stream ? { stream: selection.stream } : {}) },
            }),
          )
        : undefined,
      search
        ? agent.get("GET /v2/services/{ref}/logs/search", { ...at, query: logSearchQuery(search, Date.now()) }).then(
            (data) => ({ data }),
            (err: unknown) => ({ problem: err instanceof AgentError ? logSearchProblem(err.status, err.message) : logSearchProblem(undefined, "Unexpected error talking to the agent.") }),
          )
        : undefined,
    ]);
    const base = serviceTabHref(ref, "logs", Array.isArray(query.server) ? query.server[0] : query.server);
    const [path, rest] = base.split("?");
    const replica = parseReplica(query.replica, view.replicas);
    const hidden: [string, string][] = [...new URLSearchParams(rest)];
    return {
      actions: <HeaderActions ctx={ctx} deployments={deployments} />,
      // The lines have the width of the screen: a log line that is not cut is read at once. The widest ones have the past logs beside it.
      children: (
        <div data-wide className="space-y-6 ultra:grid ultra:grid-cols-[minmax(0,1fr)_minmax(0,26%)] ultra:items-start ultra:gap-6 ultra:space-y-0">
          <PageBody>
            {!open && <LogSearch selection={search} found={found} logs={"problem" in list ? [] : list.items} base={base} path={path} hidden={hidden} name={refKey(ref)} />}
            {open && !("problem" in list) ? (
              open.error !== undefined ? (
                <Callout tone="warning" title="This log could not be read">
                  {open.error === "not found" ? "It is not kept any more." : open.error}
                </Callout>
              ) : (
                <PastLogView result={open.data} selection={selection} base={base} path={path} hidden={hidden} />
              )
            ) : search ? null : (
              <>
                <ReplicaPills replicas={view.replicas} selected={replica} base={base} />
                <ServiceLive key={`${view.updated_at} ${replica}`} serverId={serverId} service={refKey(ref)} running={view.state !== "stopped" && view.version !== undefined} replica={replica} show="logs" visits={view.hosts.length > 0} />
              </>
            )}
          </PageBody>
          <Section title="Past logs" description="Of the containers a deployment replaced, or removed because they failed." actions={open && <TextLink href={base} className="text-[13px]">Back to the live log</TextLink>}>
            {"problem" in list ? (
              <Callout tone="muted" title={list.problem.title}>
                {list.problem.text}
              </Callout>
            ) : list.items.length === 0 ? (
              <Card>
                <EmptyState icon={<ICONS.history />} title="No past log yet" description={`The next deployment of ${view.service} replaces its container: the log of the one that goes will be here.`} />
              </Card>
            ) : (
              <PastLogList logs={list.items} deployments={deployments} base={base} open={selection.id} />
            )}
          </Section>
        </div>
      ),
    };
  });
}
