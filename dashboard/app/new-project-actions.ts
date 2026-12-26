"use server";

import type { ConfigOutcome } from "@/contract/types";
import { fleetSnapshot } from "@/lib/fleet-cache";
import { projectHref } from "@/lib/nav-core";
import { nameIssue } from "@/lib/new-project-wizard-core";
import { runOp } from "@/lib/ops/action";
import { deployNewServices } from "@/lib/ops/first-deploy";
import { makeSecrets } from "@/lib/ops/made-secrets";
import { putConfig } from "@/lib/ops/config";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { ok } from "@/lib/ops/result";
import { RepoReadError, readRepo, type RepoRead } from "@/lib/repo-read";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";
import { detectStack, type Detection } from "@/lib/stack-detect-core";

// The new-project wizard: reading a repository to propose a file, and writing the file the operator settled on. The check of the
// text while it is edited is the project editor's (validateProjectConfigAction): the same verdict a save gets.

export type Inspection =
  | { ok: true; repo: string; branch: string; defaultBranch: string; ref: RepoRead["ref"]; anonymous: boolean; private: boolean; truncated: boolean; detection: Detection }
  | { ok: false; error: string };

/**
 * Reads a repository (its files and a few manifests, nothing is kept) and says what it looks like. `repo` is what was typed:
 * owner/name, or an address, which may carry a branch, a tag or a commit. A public repository reads with no GitHub connection
 * (`anonymous`): the project made from it has no push webhook.
 */
export async function inspectRepoAction(repo: string, branch?: string): Promise<Inspection> {
  await requireSession();
  let read: RepoRead;
  try {
    read = await readRepo(repo, branch);
  } catch (err) {
    if (err instanceof RepoReadError) return { ok: false, error: err.message };
    throw err;
  }
  return { ok: true, repo: read.repo, branch: read.branch, defaultBranch: read.defaultBranch, ref: read.ref, anonymous: read.anonymous, private: read.private, truncated: read.truncated, detection: detectStack(read.snapshot) };
}

/**
 * Creates the project: its file is written (PUT without a base hash) on the server, which checks it, versions it and applies
 * it. A file written here decides what runs, so it needs the unlock; a project of that name that already exists is refused,
 * not replaced. `made`: the secrets that were made for it.
 */
export async function createProjectAction(serverId: string, project: string, content: string): Promise<ActionOutcome<ConfigOutcome & { made: string[] }>> {
  await requireSession();
  const locked = await stepUpError(stepUp.projectCreation(project, false), `create the project ${project}`);
  if (locked) return refusal(locked);
  const snapshot = await fleetSnapshot(serverId);
  if (!snapshot) return refusal("Unknown server.", "not_found");
  const taken = nameIssue(project, snapshot.projects.map((p) => p.name));
  if (taken !== null) return refusal(taken, "conflict");
  return runOp(
    serverId,
    async (ctx) => {
      const written = await putConfig(ctx, { project, content, comment: "created from the new-project wizard" });
      if (!written.ok) return written;
      const made = await makeSecrets(ctx, project, content);
      // Its services are on their way when the page opens: the first thing to do with a new project is to see it run.
      await deployNewServices(ctx, project);
      return ok({ ...written.value, made });
    },
    { refresh: [{ kind: "project", project }], paths: [projectHref(project), "/projects"] },
  );
}
