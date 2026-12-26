import "server-only";
import { randomBytes } from "node:crypto";
import { buildsPhp, madeSecret, secretsToMake } from "@/lib/made-secrets-core";
import type { OpsContext } from "@/lib/ops/context";
import { setSecrets } from "@/lib/ops/secrets";

/**
 * Gives a new project the secrets that only have to be random, so that its first deployment does not wait for them. One that has
 * a value, on the server or left by a project of the same name, is not touched. It never fails the creation: a secret that is
 * missing is told by the project page. `content` is the file of the project. Returns the names it made.
 */
export async function makeSecrets(ctx: OpsContext, project: string, content: string): Promise<string[]> {
  try {
    const php = buildsPhp(content);
    const { secrets: declared } = await ctx.agent.get("GET /v2/projects/{project}", { params: { project }, fresh: true });
    if (secretsToMake(declared, new Set(), php).length === 0) return [];
    // A value of an environment or of a service wins over the one of the project, whatever is made here. A scope has 200 at most.
    const known = await Promise.all(["server", `project:${project}`].map((scope) => ctx.agent.get("GET /v2/secrets", { query: { scope, limit: 200 }, fresh: true })));
    const names = secretsToMake(declared, new Set(known.flatMap((page) => page.items.map((s) => s.name))), php);
    if (names.length === 0) return [];
    const result = await setSecrets(ctx, { scope: `project:${project}`, set: Object.fromEntries(names.map((name) => [name, madeSecret(name, randomBytes(32))])) });
    return result.ok ? names : [];
  } catch {
    return [];
  }
}
