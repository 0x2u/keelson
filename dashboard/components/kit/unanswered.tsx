import { CloudOffIcon } from "lucide-react";
import { MayLink } from "@/components/kit/access";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { cantTell } from "@/lib/attention-core";

export interface Unanswered {
  id: string;
  name: string;
  reason?: string;
}

/**
 * Stands where an empty state would when a server did not answer: "nothing here" is not known, so it says it cannot tell,
 * names the servers and links to them.
 */
export function CantTell({ servers, what }: { servers: Unanswered[]; what: string }) {
  return (
    <EmptyState
      icon={<CloudOffIcon />}
      title={cantTell(servers)}
      description={
        <>
          {what} cannot be listed until {servers.length === 1 ? "it answers" : "they answer"}, so there may well be some.{" "}
          {servers.map((s, i) => (
            <span key={s.id}>
              {i > 0 && ", "}
              <MayLink href={`/servers/${encodeURIComponent(s.id)}`} className="font-medium text-accent-text hover:underline">
                Open {s.name}
              </MayLink>
            </span>
          ))}
        </>
      }
    />
  );
}

/** Above data shown for the servers that answered: whose part is missing, and why. */
export function UnansweredNotice({ servers, what }: { servers: Unanswered[]; what: string }) {
  if (servers.length === 0) return null;
  return (
    <Callout tone="warning" icon={<CloudOffIcon />} title={cantTell(servers)}>
      {what}: the part on {servers.length === 1 ? "that server" : "those servers"} is missing until {servers.length === 1 ? "it answers" : "they answer"}; the other servers are shown as they are.
    </Callout>
  );
}
