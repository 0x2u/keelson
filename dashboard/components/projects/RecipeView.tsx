import { cn } from "@/lib/utils";
import type { RecipeEntry } from "@/lib/service-view-core";

const WORD = { active: "On", inactive: "Off", planned: "Planned" } as const;

/** One list of the recipe, a line per entry with its state in a word at the right: on, off (it could be), planned (reserved by the platform, shown and never offered). */
function Entries({ label, entries, empty }: { label: string; entries: RecipeEntry[]; empty?: string }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-medium">{label}</h3>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty ?? "None."}</p>
      ) : (
        <ul className="divide-y border-y">
          {entries.map((e) => (
            <li key={e.name} className={cn("flex items-start justify-between gap-3 py-2 text-sm", e.state !== "active" && "text-muted-foreground")} data-state={e.state}>
              <div className="min-w-0">
                <span>{e.label}</span>
                {e.detail && <span className="ml-2 font-mono text-xs text-muted-foreground">{e.detail}</span>}
                {e.summary && <p className="text-xs text-muted-foreground">{e.summary}</p>}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{WORD[e.state as keyof typeof WORD] ?? e.state}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What the service does and when, from what the agent says of it: what starts a deployment, the phases a deployment goes
 * through, what a build can publish to. The project's file is the source: change it in the project's Configuration tab.
 */
export function RecipeView({ manual, triggers, phases, steps, publish }: { manual: boolean; triggers: RecipeEntry[]; phases: { name: string; label: string }[]; steps: RecipeEntry[]; publish: RecipeEntry[] }) {
  return (
    <div className="grid gap-8 md:grid-cols-2">
      <div className="space-y-2">
        <Entries label="Deployed when" entries={triggers} />
        {manual && <p className="text-xs text-muted-foreground">No trigger is set: this service is deployed on demand only.</p>}
      </div>
      <Entries label="A deployment goes through" entries={phases.map((p) => ({ name: p.name, label: p.label, state: "active" as const }))} empty="No deployment yet: its phases show after the first." />
      <Entries label="Kinds of step a pipeline can have" entries={steps} />
      {publish.length > 0 && <Entries label="A build can publish to" entries={publish} />}
    </div>
  );
}
