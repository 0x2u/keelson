import "server-only";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { githubRepos } from "@/lib/github";
import { listInstalledRepos } from "@/lib/github-app";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { runsMysql } from "@/lib/managed-database-core";
import { hasRuntime, type PickableRepo, type WizardServer } from "@/lib/new-project-wizard-core";
import { loadCapabilities } from "@/lib/project-data";

/** The servers a project can go to, with the projects each holds, and the ones that cannot take it, with why. */
export async function loadWizardServers(): Promise<WizardServer[]> {
  const snapshots = await fleetSnapshots();
  const serving = snapshots.filter((s) => s.server.serves);
  return Promise.all(
    serving.map(async (s): Promise<WizardServer> => {
      const base = { id: s.server.id, name: s.server.name, projects: s.projects.map((p) => p.name) };
      if (s.reach !== "up") return { ...base, unusable: s.error ?? "the agent does not answer" };
      if (!s.server.canDeploy) return { ...base, unusable: "it is read-only here: add its deploy access in the server's settings" };
      const capabilities = await loadCapabilities(s.server.id);
      return { ...base, privateNetwork: hasRuntime(capabilities, "private_network"), rehearsal: hasRuntime(capabilities, "migration_rehearsal"), keptFiles: hasRuntime(capabilities, "kept_files"), serviceAddress: hasRuntime(capabilities, "service_address"), mysql: runsMysql(capabilities) };
    }),
  );
}

/**
 * The repositories a project can be made from: those the GitHub App is installed on (with their default branch and whether
 * they are private), then those only a connected token can see. Whatever cannot be listed is left out: the wizard then takes
 * the name typed.
 */
export async function loadRepos(): Promise<PickableRepo[]> {
  const out = new Map<string, PickableRepo>();
  if (githubAppSummary() !== null) {
    try {
      for (const r of await listInstalledRepos()) out.set(r.fullName.toLowerCase(), { fullName: r.fullName, defaultBranch: r.defaultBranch, private: r.private });
    } catch {
      // The App's list is not available now: the token's, if any, still is.
    }
  }
  const connection = githubConnection();
  if (connection) {
    try {
      for (const name of await githubRepos(connection.token)) if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), { fullName: name, defaultBranch: "", private: false });
    } catch {
      // The token's list is not available now.
    }
  }
  return [...out.values()];
}

