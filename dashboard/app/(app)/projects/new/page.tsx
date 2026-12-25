import type { Metadata } from "next";
import Link from "next/link";
import { NewProjectDoors } from "@/components/new-project/NewProjectDoors";
import { NewProjectWizard } from "@/components/new-project/NewProjectWizard";
import { TemplateGrid } from "@/components/new-project/TemplateGrid";
import { TemplateWizard } from "@/components/new-project/TemplateWizard";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page";
import { loadCapabilities } from "@/lib/capabilities";
import { publicUrl } from "@/lib/env";
import type { PickerData } from "@/lib/connections-core";
import { loadPickerData } from "@/lib/connections";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { loadRepos, loadWizardServers } from "@/lib/new-project";
import { optionsOf, WRITTEN_PROVIDERS, WRITTEN_TRIGGERS, wizardHref } from "@/lib/new-project-wizard-core";
import { requireSession } from "@/lib/session";
import { templateHref, viewOf } from "@/lib/templates-core";
import type { BackupTarget } from "@/lib/service-edit-core";
import { requireSession } from "@/lib/session";
import { knownTarget, volumeBackupSupport } from "@/lib/volume-backup-data";

export const metadata: Metadata = { title: "New project" };
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

const DOOR_TITLE = { repository: "From a repository", image: "From an image", import: "Import a project file" } as const;
const DOOR_TEXT = {
  repository: "Keelson reads the repository, tells what it is and proposes the project file. Nothing is written before you create it.",
  image: "Run a public image behind a domain. Nothing is written before you create it.",
  import: "Paste a project file: it is checked line by line, and nothing is written before you create it.",
} as const;

const TEMPLATE_TITLE = "Start from a template";
const TEMPLATE_TEXT = "A well-known app that runs from one pinned image, its data in a volume. You read the project file and name it before anything is written.";
const TEMPLATE_REVIEW_TEXT = "The project file the template writes. Name it, choose the server, give it a domain, then read the file: nothing is written before you create it.";

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  const query = await searchParams;
  const server = one(query.server);
  const caps = await loadCapabilities();
  const providers = optionsOf(caps, "source_provider", WRITTEN_PROVIDERS);
  const view = viewOf({ door: one(query.door), repo: one(query.repo), template: one(query.template) });
  const asked = server ? { server } : {};
  const here =
    view.kind === "door"
      ? { title: DOOR_TITLE[view.door], text: DOOR_TEXT[view.door] }
      : view.kind === "template"
        ? { title: view.template.name, text: TEMPLATE_REVIEW_TEXT }
        : view.kind === "templates"
          ? { title: TEMPLATE_TITLE, text: TEMPLATE_TEXT }
          : null;

  const header = (
    <PageHeader
      crumbs={
        here === null
          ? [{ label: "Projects", href: "/projects" }, { label: "New project" }]
          : [
              { label: "Projects", href: "/projects" },
              { label: "New project", href: wizardHref(asked) },
              ...(view.kind === "template" ? [{ label: TEMPLATE_TITLE, href: templateHref(asked) }] : []),
              { label: here.title },
            ]
      }
      title={here === null ? "Where does the project come from?" : here.title}
      description={here === null ? "All four ways end at the project file, which you read and edit before anything is written." : here.text}
      actions={
        here !== null && (
          <Button variant="ghost" asChild>
            <Link href={view.kind === "template" ? templateHref(asked) : wizardHref(asked)}>{view.kind === "template" ? "Another template" : "Another way"}</Link>
          </Button>
        )
      }
    />
  );

  if (view.kind === "doors") {
    return (
      <>
        {header}
        <NewProjectDoors githubConnected={githubAppSummary() !== null || githubConnection() !== null} {...asked} providers={providers} />
      </>
    );
  }

  if (view.kind === "templates") {
    return (
      <>
        {header}
        <TemplateGrid {...asked} />
      </>
    );
  }

  const servers = await loadWizardServers();
  if (!servers.some((s) => s.unusable === undefined)) {
    return (
      <>
        {header}
        <Card>
          <EmptyState
            icon={<ICONS.server />}
            title="No server to deploy to"
            description={
              <>
                A project goes to an online server that is not read-only here.
                {servers.length > 0 && (
                  <ul className="mt-3 grid gap-1 text-left">
                    {servers.map((s) => (
                      <li key={s.id}>
                        <span className="font-medium text-fg">{s.name}</span>: {s.unusable}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            }
            actions={
              <Button asChild>
                <Link href="/servers">Open servers</Link>
              </Button>
            }
          />
        </Card>
      </>
    );
  }

  if (view.kind === "template") {
    // Where each server's backups go and who reads them, so that an app with data is created with its own.
    const snapshots = view.template.data === undefined ? [] : await fleetSnapshots();
    const backups = Object.fromEntries(
      await Promise.all(
        snapshots
          .filter((s) => servers.some((w) => w.id === s.server.id && w.unusable === undefined))
          .map(async (s) => [s.server.id, await volumeBackupSupport(s.server.id, s.projects)] as const),
      ),
    );
    return (
      <>
        {header}
        <TemplateWizard template={view.template} servers={servers} {...(server ? { initialServerId: server } : {})} publicUrl={publicUrl()?.href ?? null} backups={backups} />
      </>
    );
  }

  // A connection a service reads is assigned to the server the file is written on, so each server's choices are read now.
  const usable = servers.filter((s) => s.unusable === undefined);
  const pickers: Record<string, PickerData> = Object.fromEntries(await Promise.all(usable.map(async (s) => [s.id, await loadPickerData("service", s.id)] as const)));
  const repos = view.door === "repository" ? await loadRepos() : [];
  // A repository with a database is proposed with its backups: what each server already encrypts them to.
  const backups: Record<string, BackupTarget> = {};
  if (view.door === "repository") {
    const snapshots = (await fleetSnapshots()).filter((s) => usable.some((w) => w.id === s.server.id));
    for (const [id, target] of await Promise.all(snapshots.map(async (s) => [s.server.id, await knownTarget(s.server.id, s.projects)] as const))) if (target) backups[id] = target;
  }

  return (
    <>
      {header}
      <NewProjectWizard
        door={view.door}
        servers={servers}
        repos={repos}
        pickers={pickers}
        providers={providers}
        triggers={optionsOf(caps, "trigger", WRITTEN_TRIGGERS)}
        kinds={optionsOf(caps, "kind", ["container", "static", "files", "database"])}
        {...(one(query.repo) ? { initialRepo: one(query.repo) } : {})}
        {...(server ? { initialServerId: server } : {})}
        publicUrl={publicUrl()?.href ?? null}
        backups={backups}
      />
    </>
  );
}
