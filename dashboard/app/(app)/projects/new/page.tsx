import type { Metadata } from "next";
import Link from "next/link";
import { NewProjectDoors } from "@/components/new-project/NewProjectDoors";
import { NewProjectWizard } from "@/components/new-project/NewProjectWizard";
import { PageHeader } from "@/components/page-header";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { loadCapabilities } from "@/lib/capabilities";
import type { PickerData } from "@/lib/connections-core";
import { loadPickerData } from "@/lib/connections";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { loadRepos, loadWizardServers } from "@/lib/new-project";
import { doorOf, optionsOf, WRITTEN_PROVIDERS, WRITTEN_TRIGGERS, wizardHref } from "@/lib/new-project-wizard-core";

export const metadata: Metadata = { title: "New project" };
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

const DOOR_TITLE = { repository: "From a repository", image: "From an image", import: "Import a project file" } as const;
const DOOR_TEXT = {
  repository: "Keelson reads the repository, tells what it is and proposes the project file. Nothing is written before you create it.",
  image: "Run a public image behind a domain: nothing is written before you create it.",
  import: "Paste a project file: it is checked line by line, and nothing is written before you create it.",
} as const;

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const server = one(query.server);
  const door = doorOf({ door: one(query.door), repo: one(query.repo) });
  const caps = await loadCapabilities();
  const providers = optionsOf(caps, "source_provider", WRITTEN_PROVIDERS);

  const header = (
    <PageHeader
      breadcrumbs={
        door === null
          ? [{ label: "Projects", href: "/projects" }, { label: "New project" }]
          : [{ label: "Projects", href: "/projects" }, { label: "New project", href: wizardHref(server ? { server } : {}) }, { label: DOOR_TITLE[door] }]
      }
      title="New project"
      description={door === null ? "Where does the project come from? All three ways end at the project file, which you read and edit before anything is written." : DOOR_TEXT[door]}
    />
  );

  if (door === null) {
    return (
      <>
        {header}
        <NewProjectDoors githubConnected={githubAppSummary() !== null || githubConnection() !== null} {...(server ? { server } : {})} providers={providers} />
      </>
    );
  }

  const servers = await loadWizardServers();
  if (!servers.some((s) => s.unusable === undefined)) {
    return (
      <>
        {header}
        <Notice
          tone="warning"
          title="No server to deploy to"
          action={
            <Button asChild variant="outline" size="sm" className="w-fit">
              <Link href="/servers">Open servers</Link>
            </Button>
          }
        >
          A project goes to an online server that is not read-only here.
          {servers.length > 0 && (
            <ul className="mt-2 list-disc pl-4">
              {servers.map((s) => (
                <li key={s.id}>
                  {s.name}: {s.unusable}
                </li>
              ))}
            </ul>
          )}
        </Notice>
      </>
    );
  }

  // A connection a service reads is assigned to the server the file is written on, so each server's choices are read now.
  const pickers: Record<string, PickerData> = {};
  await Promise.all(servers.filter((s) => s.unusable === undefined).map(async (s) => void (pickers[s.id] = await loadPickerData("service", s.id))));
  const repos = door === "repository" ? await loadRepos() : [];

  return (
    <>
      {header}
      <NewProjectWizard
        door={door}
        servers={servers}
        repos={repos}
        pickers={pickers}
        providers={providers}
        triggers={optionsOf(caps, "trigger", WRITTEN_TRIGGERS)}
        kinds={optionsOf(caps, "kind", ["container", "static", "files", "database"])}
        {...(one(query.repo) ? { initialRepo: one(query.repo) } : {})}
        {...(server ? { initialServerId: server } : {})}
      />
    </>
  );
}
