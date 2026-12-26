"use client";

import { ArrowLeftIcon } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { GeneratedHost } from "@/components/new-project/GeneratedHost";
import { ImageStep } from "@/components/new-project/ImageStep";
import { ProjectCard } from "@/components/new-project/ProjectCard";
import { ProposalFile } from "@/components/new-project/ProposalFile";
import { ShapeStep, type ShapeState } from "@/components/new-project/ShapeStep";
import { SourceStep, type Found } from "@/components/new-project/SourceStep";
import { Stepper } from "@/components/new-project/Stepper";
import { BackupKeyField, backupKeyError } from "@/components/projects/BackupKeyField";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { PickerData } from "@/lib/connections-core";
import { blockers, imageName, imageService, initialServer, initialTrigger, pinnedRefNote, slugName, unroutedServices, type DoorId, type ImageInput, type Option, type PickableRepo, type WizardServer } from "@/lib/new-project-wizard-core";
import { parseKept, savesFiles, withKept } from "@/lib/kept-files-core";
import { withoutMysql } from "@/lib/managed-database-core";
import { withoutAddresses } from "@/lib/redis-core";
import { projectNameOf, renderProject, type SourceSpec } from "@/lib/project-file-core";
import { AGE_RECIPIENT, type BackupTarget } from "@/lib/service-edit-core";
import { withRunChoice } from "@/lib/run-mode-core";
import { manualDraft, MANUAL_STACKS, type Detection, type ServiceDraft } from "@/lib/stack-detect-core";

type StepId = "source" | "image" | "shape" | "file";

const STEPS: Record<Exclude<DoorId, "import">, readonly { id: StepId; label: string }[]> = {
  repository: [
    { id: "source", label: "Repository" },
    { id: "shape", label: "What it is" },
    { id: "file", label: "The file" },
  ],
  image: [
    { id: "image", label: "Image" },
    { id: "file", label: "The file" },
  ],
};

/** The heading of each step: what it asks, in one line under it. */
const HEADINGS: Record<StepId, { title: string; text: string }> = {
  source: { title: "Where is the code?", text: "Keelson reads a GitHub repository (a public one needs no connection) and proposes what to run. A checkout on the server is described by you." },
  shape: { title: "What it is", text: "Keep or drop what was found, say how it runs, give a host to what answers HTTP, choose what deploys it." },
  image: { title: "Which image?", text: "The image, the port it listens on and the domain it answers to." },
  file: { title: "The project file", text: "Everything you answered, as the file the server will hold. Edit it freely: the agent checks it as you type." },
};

/** What was read or chosen about where the code comes from. */
type Origin = { kind: "repo"; found: Found } | { kind: "checkout"; dir: string };

const FIRST: Record<DoorId, StepId> = { repository: "source", image: "image", import: "file" };

/** Back and the way on, at the bottom of a step. */
function StepNav({ back, children }: { back?: () => void; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
      {back ? (
        <Button variant="ghost" onClick={back}>
          <ArrowLeftIcon />
          Back
        </Button>
      ) : (
        <span />
      )}
      {children}
    </div>
  );
}

/**
 * The new-project wizard, for its three doors. Every door ends at the project file: the answers of the earlier steps write a
 * proposal, the file step shows it as text, checks it with the agent and creates the project. Editing the text by hand ends
 * the link with the form (the form would otherwise overwrite the edit), until the proposal is taken back.
 */
export function NewProjectWizard({
  door,
  servers,
  repos,
  pickers,
  providers,
  triggers,
  kinds,
  initialRepo,
  initialServerId,
  publicUrl = null,
  backups = {},
}: {
  door: DoorId;
  servers: WizardServer[];
  repos: PickableRepo[];
  pickers: Record<string, PickerData>;
  providers: Option[];
  triggers: Option[];
  kinds: Option[];
  initialRepo?: string;
  initialServerId?: string;
  /** The address the dashboard is served at: a generated one lets a service with no domain have one with no DNS (components/new-project/GeneratedHost.tsx). */
  publicUrl?: string | null;
  /** The key and destinations each server's backups use, by server id; a server with none is not in it. */
  backups?: Record<string, BackupTarget>;
}) {
  const [step, setStep] = useState<StepId>(FIRST[door]);
  const [furthest, setFurthest] = useState(0);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [drafts, setDrafts] = useState<ServiceDraft[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [shape, setShape] = useState<ShapeState>({ name: "", server: initialServer(servers, initialServerId), excluded: [], hosts: {}, runs: {}, kept: {}, connections: {}, trigger: { kind: "auto" }, branch: "main" });
  const [image, setImage] = useState<ImageInput>({ image: "", port: "80", healthPath: "" });
  const [imageHost, setImageHost] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [backupKey, setBackupKey] = useState("");

  // The image door names the project after the image until the operator says otherwise.
  const projectName = door === "image" && shape.name === "" ? imageName(image.image) : shape.name;
  const hosts = useMemo(() => (door === "image" ? { [imageName(image.image)]: imageHost } : shape.hosts), [door, image.image, imageHost, shape.hosts]);

  const steps = door === "import" ? null : STEPS[door];
  const go = (id: StepId) => {
    setStep(id);
    if (steps) setFurthest((f) => Math.max(f, steps.findIndex((s) => s.id === id)));
    window.scrollTo({ top: 0 });
  };

  const agent = servers.find((s) => s.id === shape.server);
  const keepsFiles = agent?.keptFiles === true;
  const givesAddresses = agent?.serviceAddress === true;
  const runsMysql = agent?.mysql === true;
  // The services the proposal writes: the ones kept, with a database reference dropped when its database was dropped.
  const services = useMemo<ServiceDraft[]>(() => {
    if (door === "image") return image.image.trim() === "" ? [] : [imageService(image, imageName(image.image))];
    const chosen = drafts.filter((s) => !shape.excluded.includes(s.name)).map((s) => withRunChoice(s, shape.runs[s.name]));
    const kept = runsMysql ? chosen : withoutMysql(chosen);
    const names = new Set(kept.map((s) => s.name));
    return (givesAddresses ? kept : withoutAddresses(kept))
      .map((s) => (s.usesServices ? { ...s, usesServices: s.usesServices.filter((u) => names.has(u.service)) } : s))
      .map((s) => (s.usesDatabase ? { ...s, usesDatabase: s.usesDatabase.filter((n) => names.has(n)) } : s))
      .map((s) => (keepsFiles ? withKept(s, shape.kept[s.name] === undefined ? (s.kept ?? []) : parseKept(shape.kept[s.name])) : s));
  }, [door, drafts, shape.excluded, shape.runs, shape.kept, image, keepsFiles, givesAddresses, runsMysql]);

  const known = shape.server === null ? undefined : backups[shape.server];
  // A database is proposed with its backups, which need a key: asked for only when the server has none.
  const needsKey = services.some((s) => s.backups !== undefined);
  // The files a program keeps, and a Redis, get theirs only when there is a key.
  const askKey = shape.server !== null && !known && (needsKey || services.some(savesFiles));
  const backup = useMemo<BackupTarget | undefined>(() => known ?? (AGE_RECIPIENT.test(backupKey) ? { recipients: [backupKey], destinations: [] } : undefined), [known, backupKey]);

  const target = servers.find((s) => s.id === shape.server);
  const privateNetwork = target?.privateNetwork;
  const rehearsal = target?.rehearsal;
  const proposal = useMemo(() => {
    if (door === "import") return "";
    const source: SourceSpec | undefined =
      origin?.kind === "repo"
        ? { repo: origin.found.repo, ...(origin.found.branch !== origin.found.defaultBranch ? { branch: origin.found.branch } : {}) }
        : origin?.kind === "checkout"
          ? { dir: origin.dir }
          : undefined;
    return renderProject({
      project: projectName === "" ? "my-project" : projectName,
      ...(source === undefined ? {} : { source }),
      branch: shape.branch,
      trigger: shape.trigger,
      services,
      hosts,
      connections: shape.connections,
      ...(backup ? { backup } : {}),
      privateNetwork,
      rehearsal,
      origin: origin?.kind === "repo" ? `Proposed by Keelson from ${origin.found.repo}@${origin.found.ref.name}. Edit freely: the agent checks the text as you type.` : "Proposed by Keelson. Edit freely: the agent checks the text as you type.",
    });
  }, [door, projectName, shape.branch, shape.trigger, hosts, shape.connections, services, origin, backup, privateNetwork, rehearsal]);
  const content = text ?? proposal;
  const name = door === "import" ? (projectNameOf(content) ?? "") : projectName;
  const chosen = servers.find((s) => s.id === shape.server) ?? null;
  const problems = blockers({ name, server: chosen, hosts: door === "import" ? {} : hosts, content });

  function found(f: Found, detection: Detection) {
    setOrigin({ kind: "repo", found: f });
    setDrafts(detection.services);
    const pinned = pinnedRefNote(f.ref, f.branch);
    setNotes([...detection.notes, ...(pinned ? [pinned] : []), ...(f.truncated ? ["The repository is large: its list of files is partial, so something may have been missed."] : [])]);
    setShape((s) => ({ ...s, name: slugName(f.repo), branch: f.branch, trigger: initialTrigger(f.anonymous), excluded: [], hosts: {}, runs: {}, kept: {}, connections: {} }));
    setText(null);
    go("shape");
  }

  function addManual(id: (typeof MANUAL_STACKS)[number]["id"]) {
    const taken = new Set(drafts.map((d) => d.name));
    let n = id === "bot" ? "bot" : id === "worker" ? "worker" : id === "python-script" || id === "node-script" ? "script" : "web";
    for (let i = 2; taken.has(n); i++) n = `${n.replace(/-\d+$/, "")}-${i}`;
    setDrafts([...drafts, manualDraft(id, n)]);
  }

  const heading = HEADINGS[step];
  return (
    <div className="grid gap-8">
      {steps && (
        <div className="rounded-xl bg-surface px-4 py-3 shadow-card">
          <Stepper steps={steps} step={step} furthest={furthest} onGo={go} />
        </div>
      )}

      <div key={step} className="grid gap-6">
        {/* The import door has one step: the page's own header already says it. */}
        {steps && (
          <div>
            <h2 className="text-lg font-semibold text-fg">{heading.title}</h2>
            <p className="mt-1 max-w-3xl text-[13px] leading-5 text-muted">{heading.text}</p>
          </div>
        )}

        {step === "source" && (
          <SourceStep
            repos={repos}
            providers={providers}
            initialRepo={initialRepo}
            onFound={(f) => found(f, f.detection)}
            onCheckout={(dir) => {
              setOrigin({ kind: "checkout", dir });
              setDrafts([]);
              setNotes([]);
              setShape((s) => ({ ...s, name: slugName(dir), excluded: [], hosts: {}, runs: {}, kept: {}, connections: {} }));
              setText(null);
              go("shape");
            }}
          />
        )}

        {step === "image" && (
          <>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
              <ImageStep input={image} onChange={setImage} host={imageHost} onHost={setImageHost} hostHelp={<GeneratedHost publicUrl={publicUrl} project={projectName} service={imageName(image.image)} value={imageHost} onUse={setImageHost} />} />
              <ProjectCard name={projectName} onName={(n) => setShape({ ...shape, name: n })} server={shape.server} onServer={(id) => setShape({ ...shape, server: id })} servers={servers} compact />
            </div>
            <StepNav>
              <Button
                variant="primary"
                onClick={() => {
                  setShape({ ...shape, name: projectName });
                  go("file");
                }}
                disabled={image.image.trim() === "" || services.length === 0}
              >
                Review the file
              </Button>
            </StepNav>
          </>
        )}

        {step === "shape" && (
          <>
            <ShapeStep state={shape} onState={setShape} servers={servers} pickers={pickers} services={drafts} notes={notes} triggers={triggers} kinds={kinds} onAddManual={addManual} anonymous={origin?.kind === "repo" && origin.found.anonymous} />
            <StepNav back={() => go("source")}>
              <Button variant="primary" onClick={() => go("file")}>
                Review the file
              </Button>
            </StepNav>
          </>
        )}

        {step === "file" && (
          <>
            <ProposalFile
              name={name}
              server={shape.server}
              content={content}
              onChange={(t) => setText(t)}
              {...(door === "import" ? {} : { proposed: { edited: text !== null }, onRegenerate: () => setText(null) })}
              blockers={problems}
              warnings={door === "import" ? [] : unroutedServices(services, hosts)}
              side={
                door === "import" ? (
                  <ProjectCard server={shape.server} onServer={(id) => setShape({ ...shape, server: id })} servers={servers} compact />
                ) : (
                  <>
                    <ProjectCard name={shape.name} onName={(n) => setShape({ ...shape, name: n })} server={shape.server} onServer={(id) => setShape({ ...shape, server: id })} servers={servers} compact />
                    {askKey && text === null && (
                      <Card>
                        <CardHeader title="Backups" titleAs="h3" description={needsKey ? "The database is backed up every night. This server has no backup key yet, and a backup without one fails." : "With a key, what the project keeps is backed up every night. This server has none yet."} />
                        <CardBody>
                          <BackupKeyField id="backup-key" value={backupKey} onChange={setBackupKey} error={backupKey === "" ? undefined : backupKeyError(backupKey)} optional={!needsKey} />
                        </CardBody>
                      </Card>
                    )}
                  </>
                )
              }
            />
            {steps && <StepNav back={() => go(door === "image" ? "image" : "shape")} />}
          </>
        )}
      </div>
    </div>
  );
}
