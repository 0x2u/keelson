import type { Observed } from "@/contract/types";
import { Fact, Facts } from "@/components/ui/data";
import { publishedPorts } from "@/lib/format";

const none = <span className="text-faint">None</span>;

/** What Docker says of a container no project's file declares: the facts the agent read, and nothing Keelson holds. */
export function ObservedFacts({ container }: { container: Observed }) {
  return (
    <Facts columns={2}>
      <Fact label="Image" className="sm:col-span-2">
        <span className="font-mono text-xs break-all">{container.image}</span>
      </Fact>
      <Fact label="State">{container.status || container.state}</Fact>
      <Fact label="Created">
        <span className="tabular">{container.created.slice(0, 16).replace("T", " ")} UTC</span>
      </Fact>
      <Fact label="Published ports">{publishedPorts(container.ports) ? <span className="font-mono text-xs">{publishedPorts(container.ports)}</span> : none}</Fact>
      <Fact label="Network">{container.network ? <span className="font-mono text-xs">{container.network}</span> : <span className="text-faint">Default</span>}</Fact>
      <Fact label="Restart policy">{container.restart ? <span className="font-mono text-xs">{container.restart}</span> : none}</Fact>
      <Fact label="Volumes">
        {container.volumes.length === 0 ? (
          none
        ) : (
          <ul className="space-y-0.5 font-mono text-xs">
            {container.volumes.map((v) => (
              <li key={v} className="break-all">
                {v}
              </li>
            ))}
          </ul>
        )}
      </Fact>
    </Facts>
  );
}
