import { Fact, Facts } from "@/components/servers/ledger";
import type { Observed } from "@/contract/types";
import { publishedPorts } from "@/lib/format";

/** What Docker says of a container no project's file declares: the facts the agent read, and nothing Keelson holds. */
export function ObservedFacts({ container }: { container: Observed }) {
  return (
    <Facts>
      <Fact label="Image">
        <span className="font-mono text-xs break-all">{container.image}</span>
      </Fact>
      <Fact label="State">{container.status || container.state}</Fact>
      <Fact label="Created">{container.created.slice(0, 16).replace("T", " ")} UTC</Fact>
      <Fact label="Published ports">{publishedPorts(container.ports) || <span className="text-muted-foreground">None</span>}</Fact>
      <Fact label="Network">{container.network ?? <span className="text-muted-foreground">Default</span>}</Fact>
      <Fact label="Restart policy">{container.restart || <span className="text-muted-foreground">None</span>}</Fact>
      <Fact label="Volumes">
        {container.volumes.length === 0 ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <ul className="font-mono text-xs">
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
