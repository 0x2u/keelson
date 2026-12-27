import type { ReactNode } from "react";
import { HostChart } from "@/components/servers/HostHistory";
import { NoChart, ServiceChart, type ChartAbout } from "@/components/servers/StatsHistory";
import { TrafficChart } from "@/components/traffic/TrafficView";
import type { Range } from "@/lib/history-core";
import { METRICS, type ChartMetric, type Subject, type Widget } from "@/lib/monitoring-core";
import { serverHostHistory, serverTraffic, serviceStats } from "@/lib/server-data";
import { trafficGap } from "@/lib/traffic-core";

/** One chart of the monitoring page, read from the agent of its server; in its place, why there is nothing to draw. */
export async function MonitorChart({ widget: w, subject, range }: { widget: Widget & { metric: ChartMetric }; subject: Subject; range: Range }) {
  const about: ChartAbout = { label: subject.label, href: subject.href };
  const none = (why: ReactNode) => (
    <NoChart title={METRICS[w.metric].label} about={about}>
      {why}
    </NoChart>
  );
  const to = Date.now();
  switch (w.metric) {
    case "load":
    case "memory":
    case "disk": {
      const { data, error } = await serverHostHistory(w.server, range);
      if (error !== undefined) return none(error);
      return data.points.length === 0 ? none("No samples yet: the first show about a minute after the agent starts.") : <HostChart metric={w.metric} history={data} range={range} to={to} about={about} />;
    }
    case "requests":
    case "errors":
    case "latency": {
      const { data, error } = await serverTraffic(w.server, range, w.service);
      if (error !== undefined) return none(error);
      const gap = trafficGap(data);
      return gap ? none(`${gap.title}.`) : <TrafficChart metric={w.metric} traffic={data} range={range} to={to} about={about} />;
    }
    case "service_cpu":
    case "service_memory": {
      const { data, error } = await serviceStats(w.server, w.service ?? "", range);
      if (error !== undefined) return none(error);
      return data.points.length === 0 ? none("No samples over this time.") : <ServiceChart metric={w.metric} history={data} range={range} to={to} about={about} />;
    }
  }
}
