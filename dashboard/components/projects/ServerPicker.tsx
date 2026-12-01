import { SegmentedNav } from "@/components/layout";

/** A project held by several servers has one file and one set of environments on each: the page shows one at a time, chosen by `?server=`. */
export function ServerPicker({ servers, current, hrefOf }: { servers: { id: string; name: string }[]; current: string; hrefOf: (serverId: string) => string }) {
  if (servers.length < 2) return null;
  return <SegmentedNav label="Server holding this project" className="mb-4" items={servers.map((s) => ({ key: s.id, label: s.name, href: hrefOf(s.id), current: s.id === current }))} />;
}
