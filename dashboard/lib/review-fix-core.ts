import type { Op, ReviewItem } from "@/contract/types";
import { isMap } from "@/lib/stage-edit-core";

// The advice of the review that one click applies: what its button says, and the edits of the project's file it makes.

interface ReviewFix {
  button: string;
  /** Said once the file is saved. */
  done: string;
  /** The edits, none when the file has nothing left to change where the button can reach. */
  ops: (doc: Record<string, unknown>, service: string | undefined) => Op[];
}

const FIXES: Partial<Record<ReviewItem["rule"], ReviewFix>> = {
  "shared-network": {
    button: "Give it its own network",
    done: "The project has its own network: each service moves to it at its next deployment",
    ops: () => [{ op: "set", path: ["network"], value: "private" }],
  },
  "migration-not-rehearsed": {
    button: "Try it on a copy first",
    done: "From the next deployment, the migration is tried on a copy of the database first",
    ops: (doc, service) => {
      const spec = service !== undefined && isMap(doc.services) ? doc.services[service] : undefined;
      const steps: unknown[] = isMap(spec) && Array.isArray(spec.before_activate) ? spec.before_activate : [];
      return steps.flatMap((s, i): Op[] => {
        if (!isMap(s) || !isMap(s.run) || s.rehearse !== undefined || (isMap(s.run.image) && s.run.image.build !== undefined)) return [];
        return [{ op: "set", path: ["services", service as string, "before_activate", i, "rehearse"], value: true }];
      });
    },
  },
};

export const reviewFix = (rule: string): ReviewFix | undefined => (Object.hasOwn(FIXES, rule) ? FIXES[rule as ReviewItem["rule"]] : undefined);
