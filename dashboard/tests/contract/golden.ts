import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// contract/agent holds what a real agent answered (scripts/capture-contract.sh writes it; CI fails when the agent would now
// answer differently). index.json says which request each file answers.

const DIR = path.resolve(import.meta.dirname, "../../../contract/agent");

/** The answers there are, by the name of the file without its extension. */
export const goldenNames = (): string[] =>
  readdirSync(DIR)
    .filter((f) => f.endsWith(".json") && f !== "index.json")
    .map((f) => f.slice(0, -".json".length))
    .sort();

/** One answer, parsed afresh: a test may change what it gets. */
export const golden = <T>(name: string): T => JSON.parse(readFileSync(path.join(DIR, `${name}.json`), "utf8")) as T;

/** The request each answer is of, by name: "GET /v2/projects/blog". */
export const requests = (): Record<string, string> => golden<Record<string, string>>("index");
