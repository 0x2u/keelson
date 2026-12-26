import type { ReactNode } from "react";
import type { StatsHistory } from "@/contract/types";
import type { Loaded } from "@/lib/data";
import { formatBytes } from "@/lib/format";

/**
 * What a container takes now, in a few words: the last point the agent recorded, or `empty` when it has none that is recent
 * (it is stopped, or has just started). `limit` adds the memory it may use.
 */
export async function ContainerUsage({ history, limit = false, empty = null }: { history: Promise<Loaded<StatsHistory>>; limit?: boolean; empty?: ReactNode }) {
  const { data } = await history;
  const last = data?.points.at(-1);
  // eslint-disable-next-line react-hooks/purity -- a server component renders once per request
  if (!data || !last || Date.now() - Date.parse(last.time) > data.step_seconds * 3000) return empty;
  const cpu = last.cpu_percent < 10 ? last.cpu_percent.toFixed(1) : Math.round(last.cpu_percent);
  return (
    <span className="whitespace-nowrap tabular" title="CPU in percent of one core, and memory">
      {cpu}% CPU · {formatBytes(last.mem_usage)}
      {limit && last.mem_limit > 0 && ` of ${formatBytes(last.mem_limit)}`}
    </span>
  );
}
