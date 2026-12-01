"use client";

import { useMemo, useState } from "react";
import { ImageStep } from "@/components/new-project/ImageStep";
import { ProjectCard } from "@/components/new-project/ProjectCard";
import { ProposalFile } from "@/components/new-project/ProposalFile";
import { ShapeStep, type ShapeState } from "@/components/new-project/ShapeStep";
import { SourceStep, type Found } from "@/components/new-project/SourceStep";
import { Stepper } from "@/components/new-project/Stepper";
import { Button } from "@/components/ui/button";
import type { PickerData } from "@/lib/connections-core";
import { blockers, imageName, imageService, initialServer, slugName, unroutedServices, type DoorId, type ImageInput, type Option, type PickableRepo, type WizardServer } from "@/lib/new-project-wizard-core";
import { projectNameOf, renderProject, type SourceSpec } from "@/lib/project-file-core";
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

/** What was read or chosen about where the code comes from. */
type Origin = { kind: "repo"; found: Found } | { kind: "checkout"; dir: string };

const FIRST: Record<DoorId, StepId> = { repository: "source", image: "image", import: "file" };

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
}) {
  const [step, setStep] = useState<StepId>(FIRST[door]);
  const [furthest, setFurthest] = useState(0);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [drafts, setDrafts] = useState<ServiceDraft[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [shape, setShape] = useState<ShapeState>({ name: "", server: initialServer(servers, initialServerId), excluded: [], hosts: {}, connections: {}, trigger: { kind: "auto" }, branch: "main" });
  const [image, setImage] = useState<ImageInput>({ image: "", port: "80", healthPath: "" });
  const [imageHost, setImageHost] = useState("");
  const [text, setText] = useState<string | null>(null);

  // The image door names the project after the image until the operator says otherwise.
  const projectName = door === "image" && shape.name === "" ? imageName(image.image) : shape.name;
  const hosts = door === "image" ? { [imageName(image.image)]: imageHost } : shape.hosts;

  const steps = door === "import" ? null : STEPS[door];
  const go = (id: StepId) => {
    setStep(id);
    if (steps) setFurthest((f) => Math.max(f, steps.findIndex((s) => s.id === id)));
  };

  // The services the proposal writes: the ones kept, with a database reference dropped when its database was dropped.
  const services = useMemo<ServiceDraft[]>(() => {
    if (door === "image") return image.image.trim() === "" ? [] : [imageService(image, imageName(image.image))];
    const kept = drafts.filter((s) => !shape.excluded.includes(s.name));
    const names = new Set(kept.map((s) => s.name));
    return kept.map((s) => (s.usesDatabase ? { ...s, usesDatabase: s.usesDatabase.filter((n) => names.has(n)) } : s));
  }, [door, drafts, shape.excluded, image]);

  const source: SourceSpec | undefined = origin?.kind === "repo" ? { repo: origin.found.repo, ...(origin.found.branch !== origin.found.defaultBranch ? { branch: origin.found.branch } : {}) } : origin?.kind === "checkout" ? { dir: origin.dir } : undefined;
  const proposal = useMemo(
    () =>
      door === "import"
        ? ""
        : renderProject({
            project: projectName === "" ? "my-project" : projectName,
            ...(source === undefined ? {} : { source }),
            branch: shape.branch,
            trigger: shape.trigger,
            services,
            hosts,
            connections: shape.connections,
            origin: origin?.kind === "repo" ? `Proposed by Keelson from ${origin.found.repo}@${origin.found.branch}. Edit freely: the agent checks the text as you type.` : "Proposed by Keelson. Edit freely: the agent checks the text as you type.",
          }),
    // `source` is derived from `origin`, so listing the origin covers it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [door, projectName, shape.branch, shape.trigger, hosts, shape.connections, services, origin],
  );
  const content = text ?? proposal;
  const name = door === "import" ? (projectNameOf(content) ?? "") : projectName;
  const chosen = servers.find((s) => s.id === shape.server) ?? null;
  const problems = blockers({ name, server: chosen, hosts: door === "import" ? {} : hosts, content });

  function found(f: Found, detection: Detection) {
    setOrigin({ kind: "repo", found: f });
    setDrafts(detection.services);
    setNotes([...detection.notes, ...(f.truncated ? ["The repository is large: its list of files is partial, so something may have been missed."] : [])]);
    setShape((s) => ({ ...s, name: slugName(f.repo), branch: f.branch, excluded: [], hosts: {}, connections: {} }));
    setText(null);
    go("shape");
  }

  function addManual(id: (typeof MANUAL_STACKS)[number]["id"]) {
    const taken = new Set(drafts.map((d) => d.name));
    let n = id === "bot" ? "bot" : id === "worker" ? "worker" : "web";
    for (let i = 2; taken.has(n); i++) n = `${n.replace(/-\d+$/, "")}-${i}`;
    setDrafts([...drafts, manualDraft(id, n)]);
  }

  return (
    <div className="space-y-6">
      {steps && <Stepper steps={steps} step={step} furthest={furthest} onGo={go} />}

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
            setShape((s) => ({ ...s, name: slugName(dir), excluded: [], hosts: {}, connections: {} }));
            setText(null);
            go("shape");
          }}
        />
      )}

      {step === "image" && (
        <div className="space-y-6">
          <ImageStep input={image} onChange={setImage} host={imageHost} onHost={setImageHost} />
          <ProjectCard name={projectName} onName={(n) => setShape({ ...shape, name: n })} server={shape.server} onServer={(id) => setShape({ ...shape, server: id })} servers={servers} />
          <Button
            onClick={() => {
              setShape({ ...shape, name: projectName });
              go("file");
            }}
            disabled={image.image.trim() === "" || services.length === 0}
          >
            Review the file
          </Button>
        </div>
      )}

      {step === "shape" && (
        <div className="space-y-6">
          <ShapeStep state={shape} onState={setShape} servers={servers} pickers={pickers} services={drafts} notes={notes} triggers={triggers} kinds={kinds} onAddManual={addManual} />
          <Button onClick={() => go("file")}>Review the file</Button>
        </div>
      )}

      {step === "file" && (
        <div className="space-y-6">
          {door === "import" && <ProjectCard server={shape.server} onServer={(id) => setShape({ ...shape, server: id })} servers={servers} />}
          <ProposalFile
            name={name}
            server={shape.server}
            content={content}
            onChange={(t) => setText(t)}
            {...(door === "import" ? {} : { proposed: { edited: text !== null }, onRegenerate: () => setText(null) })}
            blockers={problems}
            warnings={door === "import" ? [] : unroutedServices(services, hosts)}
          />
          {steps && (
            <Button variant="ghost" onClick={() => go(door === "image" ? "image" : "shape")}>
              Back
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
