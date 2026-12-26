"use client";

import { PencilIcon, PlusIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { saveServiceStageAction } from "@/app/project-config-actions";
import { toastSaved } from "@/components/config/saved-toast";
import { DurationField, moveItem, ReorderButtons, SaveProblems, StringListField } from "@/components/config/FormParts";
import { useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, SelectField, TextField } from "@/components/ui/form";
import type { Op } from "@/contract/types";
import {
  buildErrors,
  buildForm,
  buildOps,
  describeOps,
  newStep,
  patchedKeys,
  presetsOf,
  rolloutErrors,
  rolloutForm,
  rolloutOps,
  severalReplicas,
  STEP_KINDS,
  stepErrors,
  IMAGE_POLICIES,
  triggerErrors,
  triggerForm,
  triggerOps,
  WEEKDAYS,
  type BuildDraft,
  type RolloutDraft,
  type ServiceSource,
  type StepDraft,
  type StepKind,
  type StepList,
  type TriggerDraft,
} from "@/lib/stage-edit-core";
import { BALANCES } from "@/lib/replicas-core";

export type EditableStage = "trigger" | "build" | "rollout";

const TITLE: Record<EditableStage, string> = { trigger: "What starts a deployment", build: "Build", rollout: "Roll out" };
const LIST_LABEL: Record<StepList, string> = { before_build: "Steps before the build", steps: "Steps that make the files", before_activate: "Steps before the new version serves", after_activate: "Steps after it serves" };
/** The keys of a service each form writes: an environment that patches one of them may override what is set here. */
const KEYS: Record<EditableStage, string[]> = { trigger: ["on", "gate", "approvals", "self_approval"], build: ["image", "build", "before_build", "steps"], rollout: ["replicas", "run", "before_activate", "after_activate"] };
const DEFAULT = "default";
const NEVER = "never";
const DAY_LABEL: Record<(typeof WEEKDAYS)[number], string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** The pencil of a stage: a dialog with the stage's form, saved into the project's file. */
export function StageEditButton({ serverId, project, baseHash, stage, source }: { serverId: string; project: string; baseHash: string; stage: EditableStage; source: ServiceSource }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`Edit ${TITLE[stage].toLowerCase()} of ${source.service}`} title="Edit">
          <PencilIcon />
        </Button>
      </DialogTrigger>
      <DialogContent size="lg">
        {open && <StageDialog serverId={serverId} project={project} baseHash={baseHash} stage={stage} source={source} onDone={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function StageDialog({ serverId, project, baseHash, stage, source, onDone }: { serverId: string; project: string; baseHash: string; stage: EditableStage; source: ServiceSource; onDone: () => void }) {
  const save = useOpAction();
  const [ops, setOps] = useState<Op[]>([]);
  const [blocked, setBlocked] = useState(false);
  const overridden = patchedKeys(source).filter((k) => KEYS[stage].includes(k));
  const changes = describeOps(source, ops);
  const submit = () =>
    save.run(
      () => saveServiceStageAction(serverId, project, baseHash, { service: source.service, env: source.env }, TITLE[stage].toLowerCase(), ops),
      (o) => {
        toastSaved(o, `${source.service}: ${TITLE[stage].toLowerCase()} saved`);
        onDone();
      },
    );
  const onChange = (next: Op[], invalid: boolean) => {
    setOps(next);
    setBlocked(invalid);
  };
  return (
    <>
      <DialogHeader title={`${TITLE[stage]} · ${source.service}`} description={`What ${project}'s file says for ${source.service}. An empty field takes the default.`} />
      <DialogBody className="space-y-5">
        {overridden.length > 0 && (
          <Callout tone="warning" title={`${source.env} changes ${overridden.join(", ")} for this service`}>
            The environment patches these keys in the file (environments.{source.env}.services.{source.service}): what is set here may not be what applies.
          </Callout>
        )}
        {stage === "trigger" && <TriggerFields source={source} onChange={onChange} />}
        {stage === "build" && <BuildFields source={source} onChange={onChange} />}
        {stage === "rollout" && <RolloutFields source={source} onChange={onChange} />}
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </DialogBody>
      <DialogFooter className="justify-between">
        <p className="min-w-0 flex-1 truncate text-xs text-muted" title={changes.join("\n")}>
          {changes.length === 0 ? "No change yet." : changes.length === 1 ? changes[0] : `${changes.length} changes: ${changes.join(" · ")}`}
        </p>
        <Button type="button" variant="primary" disabled={ops.length === 0 || blocked} loading={save.pending} onClick={submit}>
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

type FieldsProps = { source: ServiceSource; onChange: (ops: Op[], invalid: boolean) => void };

/** A form's draft: the edits and the verdict are reported on every change, never in an effect. */
function useDraft<D>(initial: D, report: (next: D) => void): [D, (next: D) => void] {
  const [draft, setDraft] = useState(initial);
  return [
    draft,
    (next) => {
      setDraft(next);
      report(next);
    },
  ];
}

function TriggerFields({ source, onChange }: FieldsProps) {
  const id = useId();
  const [form] = useState(() => triggerForm(source));
  const [d, set] = useDraft<TriggerDraft>(form.draft, (next) => onChange(triggerOps(source, form.draft, next), Object.keys(triggerErrors(next)).length > 0));
  const errors = triggerErrors(d);
  return (
    <div className="space-y-4">
      {form.scope === "environment" && (
        <Callout tone="info" title={`Set for the whole ${source.env} environment`}>
          {source.env} has its own triggers: they apply to every service of it, and this form edits them there.
        </Callout>
      )}
      <CheckboxField id={`${id}-push`} label="A push deploys it" hint="The push to a branch of the project's repository, through the GitHub App." checked={d.push} onCheckedChange={(v) => set({ ...d, push: v === true })} />
      {d.push && (
        <div className="grid gap-4 pl-7 sm:grid-cols-2">
          <StringListField id={`${id}-branches`} label="Branches" help="Empty: the project's branch." values={d.branches} onChange={(branches) => set({ ...d, branches })} placeholder="main" addLabel="Add a branch" />
          <StringListField id={`${id}-paths`} label="Only when these files change" help="Globs such as web/**. Empty: any file." values={d.paths} onChange={(paths) => set({ ...d, paths })} placeholder="web/**" addLabel="Add a path" />
        </div>
      )}
      {form.canWatch && <CheckboxField id={`${id}-watch`} label="A change of its files publishes it" hint="The files of the project's source folder, once they settle for 10 seconds." checked={d.watch} onCheckedChange={(v) => set({ ...d, watch: v === true })} />}
      {form.canUpdate && (
        <div className="space-y-3">
          <SelectField
            id={`${id}-update`}
            label="Take new images by itself"
            hint="The agent deploys them like any deployment, and never a later major version."
            value={d.imagePolicy || NEVER}
            onValueChange={(v) => set({ ...d, imagePolicy: v === NEVER ? "" : (v as TriggerDraft["imagePolicy"]) })}
            options={[{ value: NEVER, label: "Never" }, ...IMAGE_POLICIES]}
          />
          {d.imagePolicy && (
            <Disclosure variant="inline" summary="When and how soon" contentClassName="space-y-4 pt-3 pl-5.5">
              <fieldset className="space-y-2">
                <legend className="text-[13px] font-medium">Days</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {WEEKDAYS.map((day) => (
                    <CheckboxField
                      key={day}
                      id={`${id}-day-${day}`}
                      label={DAY_LABEL[day]}
                      checked={d.windowDays.includes(day)}
                      onCheckedChange={(v) => set({ ...d, windowDays: v === true ? [...d.windowDays, day] : d.windowDays.filter((x) => x !== day) })}
                    />
                  ))}
                </div>
                <p className="text-xs text-muted">None ticked: every day.</p>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-3">
                <TextField id={`${id}-from`} label="From" hint="Empty: any time." error={errors.window} value={d.windowFrom} onChange={(e) => set({ ...d, windowFrom: e.target.value })} placeholder="03:00" />
                <TextField id={`${id}-to`} label="To" hint="Before From: past midnight." value={d.windowTo} onChange={(e) => set({ ...d, windowTo: e.target.value })} placeholder="05:00" />
                <TextField id={`${id}-zone`} label="Time zone" hint="Empty: UTC." error={errors.timezone} value={d.timezone} onChange={(e) => set({ ...d, timezone: e.target.value })} placeholder="Europe/Paris" />
              </div>
              <DurationField id={`${id}-age`} label="Only once it is this old" help="Counted from when the agent first saw it. Empty: at once." error={errors.minAge} value={d.minAge} onChange={(minAge) => set({ ...d, minAge })} placeholder="48h" />
            </Disclosure>
          )}
        </div>
      )}
      <CheckboxField
        id={`${id}-gate`}
        label="Wait for an approval"
        hint={form.envGate ? `Every deployment in ${source.env} waits for one already.` : "A deployment waits until someone approves it on its page."}
        checked={d.gate || form.envGate}
        disabled={form.envGate}
        onCheckedChange={(v) => set({ ...d, gate: v === true })}
      />
      {d.gate && (
        <div className="ml-7 grid gap-4">
          <TextField id={`${id}-approvals`} label="People who must approve" hint="Each one counts once. Rejecting takes one." error={errors.approvals} value={d.approvals} onChange={(e) => set({ ...d, approvals: e.target.value })} inputMode="numeric" className="max-w-56" />
          <CheckboxField id={`${id}-self`} label="Not by who asked for the deployment" checked={!d.selfApproval} onCheckedChange={(v) => set({ ...d, selfApproval: v !== true })} />
        </div>
      )}
      {form.others.length > 0 && <p className="text-xs text-muted">Kept as written: {form.others.join(", ")}.</p>}
    </div>
  );
}

function BuildFields({ source, onChange }: FieldsProps) {
  const id = useId();
  const [form] = useState(() => buildForm(source));
  const report = (next: BuildDraft) => onChange(buildOps(source, form, form.draft, next), Object.keys(buildErrors(form, next)).length > 0 || stepsInvalid(next.steps));
  const [d, set] = useDraft<BuildDraft>(form.draft, report);
  const errors = buildErrors(form, d);
  return (
    <div className="space-y-5">
      {source.kind === "container" && !form.builds && (
        <TextField id={`${id}-image`} label="Image" hint="The repository the agent pulls, without the tag: a deployment names the tag." value={d.image} onChange={(e) => set({ ...d, image: e.target.value })} error={errors.image} mono />
      )}
      {form.builds && (
        <>
          {form.on && <Callout tone="muted" title={`Built on ${form.on}`}>The image is built there and handed over. Which server builds is set in the file, on both servers.</Callout>}
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField id={`${id}-preset`} label="Preset" hint="Writes the Dockerfile for a common stack." value={d.preset || DEFAULT} onValueChange={(v) => set({ ...d, preset: v === DEFAULT ? "" : v })} options={presetsOf(source.kind).map((p) => ({ value: p || DEFAULT, label: p || "None: a Dockerfile" }))} />
            {!d.preset && <TextField id={`${id}-dockerfile`} label="Dockerfile" placeholder="Dockerfile" value={d.dockerfile} onChange={(e) => set({ ...d, dockerfile: e.target.value })} mono />}
            <TextField id={`${id}-memory`} label="Memory" placeholder="The server's limit" hint="Such as 2g or 3GiB." value={d.memory} onChange={(e) => set({ ...d, memory: e.target.value })} mono />
            <TextField id={`${id}-cpus`} label="CPUs" placeholder="The server's limit" value={d.cpus} onChange={(e) => set({ ...d, cpus: e.target.value })} error={errors.cpus} mono />
            <SelectField id={`${id}-network`} label="Network" hint="The server's own network reaches what it reaches (a tunnel to a database); it needs host networks allowed in the server's file." value={d.network || DEFAULT} onValueChange={(v) => set({ ...d, network: v === DEFAULT ? "" : v })} options={[{ value: DEFAULT, label: "Docker's default" }, { value: "host", label: "The server's network (host)" }]} />
            <DurationField id={`${id}-timeout`} label="Time limit" placeholder="30m" value={d.timeout} onChange={(timeout) => set({ ...d, timeout })} error={errors.timeout} />
          </div>
        </>
      )}
      {form.lists.map((l) => (
        <StepsField key={l} list={l} steps={d.steps[l] ?? []} databases={source.databases} onChange={(steps) => set({ ...d, steps: { ...d.steps, [l]: steps } })} />
      ))}
    </div>
  );
}

function RolloutFields({ source, onChange }: FieldsProps) {
  const id = useId();
  const [form] = useState(() => rolloutForm(source));
  const report = (next: RolloutDraft) => onChange(rolloutOps(source, form, form.draft, next), Object.keys(rolloutErrors(next)).length > 0 || stepsInvalid(next.steps));
  const [d, set] = useDraft<RolloutDraft>(form.draft, report);
  const errors = rolloutErrors(d);
  // Blue/green is what a service a route serves gets by default; the soak and the drain are its.
  const strategy = d.strategy || (source.routed ? "switch" : "replace");
  return (
    <div className="space-y-5">
      {form.container && (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id={`${id}-strategy`}
            label="Strategy"
            value={d.strategy || DEFAULT}
            onValueChange={(v) => set({ ...d, strategy: v === DEFAULT ? "" : (v as RolloutDraft["strategy"]) })}
            options={[
              { value: DEFAULT, label: "Default", hint: "blue/green when a route serves it" },
              { value: "switch", label: "Blue/green", hint: "the new beside the old" },
              { value: "replace", label: "Replace", hint: "in place" },
            ]}
          />
          {d.strategy === "replace" && (
            <SelectField
              id={`${id}-order`}
              label="Order"
              value={d.order || DEFAULT}
              onValueChange={(v) => set({ ...d, order: v === DEFAULT ? "" : (v as RolloutDraft["order"]) })}
              options={[
                { value: DEFAULT, label: "Default", hint: "stop first on fixed ports" },
                { value: "start_first", label: "Start the new one first" },
                { value: "stop_first", label: "Stop the old one first" },
              ]}
            />
          )}
          {form.healthEditable ? (
            <TextField id={`${id}-health`} label="Health check" placeholder="/api/health" hint="A path the new version must answer before it serves. Empty: it only has to keep running." value={d.health} onChange={(e) => set({ ...d, health: e.target.value })} error={errors.health} mono />
          ) : (
            <p className="text-[13px] text-muted">The health check is not a path (TCP, a command): edit it in the file.</p>
          )}
          <TextField
            id={`${id}-replicas`}
            label="Replicas"
            placeholder="1"
            hint="How many containers run it on this server, with the visitors shared between them."
            value={d.replicas}
            onChange={(e) => set({ ...d, replicas: e.target.value })}
            error={errors.replicas}
            inputMode="numeric"
          />
          {severalReplicas(d) && (
            <SelectField
              id={`${id}-balance`}
              label="A visitor goes to"
              value={d.balance || DEFAULT}
              onValueChange={(v) => set({ ...d, balance: v === DEFAULT ? "" : (v as RolloutDraft["balance"]) })}
              options={[{ value: DEFAULT, label: "Default", hint: "the least busy one" }, ...BALANCES]}
            />
          )}
          <SelectField
            id={`${id}-block`}
            label="Refuse a vulnerable image"
            hint="The image is scanned before anything starts. Only a vulnerability a newer package fixes refuses it, and a rollback is never refused."
            value={d.block || DEFAULT}
            onValueChange={(v) => set({ ...d, block: v === DEFAULT ? "" : (v as RolloutDraft["block"]) })}
            options={[
              { value: DEFAULT, label: "No", hint: "nothing is refused" },
              { value: "critical", label: "Critical" },
              { value: "high", label: "Critical or high" },
            ]}
          />
          {strategy !== "replace" && (
            <>
              <DurationField id={`${id}-soak`} label="Watch it for" placeholder="1m" help="After the traffic moves, the new version is watched this long; a failure puts the old one back." value={d.soak} onChange={(soak) => set({ ...d, soak })} error={errors.soak} />
              <DurationField id={`${id}-drain`} label="Keep the old one for" placeholder="5s" help="How long the previous version finishes its requests." value={d.drain} onChange={(drain) => set({ ...d, drain })} error={errors.drain} />
            </>
          )}
        </div>
      )}
      {form.lists.map((l) => (
        <StepsField key={l} list={l} steps={d.steps[l] ?? []} databases={source.databases} onChange={(steps) => set({ ...d, steps: { ...d.steps, [l]: steps } })} />
      ))}
    </div>
  );
}

const stepsInvalid = (lists: Partial<Record<StepList, StepDraft[]>>): boolean => Object.values(lists).some((steps) => steps?.some((s) => Object.keys(stepErrors(s)).length > 0));

/** An ordered list of steps: each one's name and what it does, moved, removed, added. */
function StepsField({ list, steps, databases, onChange }: { list: StepList; steps: StepDraft[]; databases: string[]; onChange: (steps: StepDraft[]) => void }) {
  const id = useId();
  const [added, setAdded] = useState(0);
  const update = (i: number, step: StepDraft) => onChange(steps.map((s, j) => (j === i ? step : s)));
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-[13px] font-medium text-fg">{LIST_LABEL[list]}</legend>
      {steps.length === 0 && <p className="text-xs text-muted">None.</p>}
      {steps.map((s, i) => (
        <StepRow
          key={s.id}
          id={`${id}-${s.id}`}
          step={s}
          databases={databases}
          onChange={(next) => update(i, next)}
          controls={<ReorderButtons noun={`step ${s.name || i + 1}`} index={i} count={steps.length} onMove={(delta) => onChange(moveItem(steps, i, delta))} onRemove={() => onChange(steps.filter((_, j) => j !== i))} />}
        />
      ))}
      <Button
        type="button"
        size="sm"
        onClick={() => {
          setAdded(added + 1);
          onChange([...steps, newStep(`${list}-new-${added}`)]);
        }}
      >
        <PlusIcon />
        Add a step
      </Button>
    </fieldset>
  );
}

function StepRow({ id, step: s, databases, onChange, controls }: { id: string; step: StepDraft; databases: string[]; onChange: (step: StepDraft) => void; controls: ReactNode }) {
  const errors = stepErrors(s);
  return (
    <div className="space-y-3 rounded-lg bg-sunken/60 p-3 shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="flex items-end gap-2">
        <TextField id={`${id}-name`} label="Name" placeholder="migrate" value={s.name} onChange={(e) => onChange({ ...s, name: e.target.value })} className="min-w-0 flex-1" />
        <SelectField id={`${id}-kind`} label="Does" value={s.kind} onValueChange={(v) => onChange({ ...s, kind: v as StepKind })} options={STEP_KINDS} className="min-w-0 flex-1" />
        {controls}
      </div>
      {s.kind === "run" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField id={`${id}-image`} label="Image" placeholder="node:22" value={s.image} onChange={(e) => onChange({ ...s, image: e.target.value })} error={errors.image} disabled={s.use !== ""} mono />
          <TextField id={`${id}-use`} label="Or the image of the step" placeholder="build" hint="build: the image of this deployment." value={s.use} onChange={(e) => onChange({ ...s, use: e.target.value })} mono />
          <TextField id={`${id}-command`} label="Command" placeholder="npx prisma migrate deploy" value={s.command} onChange={(e) => onChange({ ...s, command: e.target.value })} className="sm:col-span-2" mono />
        </div>
      )}
      {s.kind === "host" && <TextField id={`${id}-command`} label="Command on the server" hint="Needs host steps allowed in the server's file." value={s.command} onChange={(e) => onChange({ ...s, command: e.target.value })} error={errors.command} mono />}
      {s.kind === "http" && (
        <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
          <SelectField id={`${id}-method`} label="Method" value={s.method || "GET"} onValueChange={(method) => onChange({ ...s, method })} options={["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((m) => ({ value: m, label: m }))} />
          <TextField id={`${id}-url`} label="Address" placeholder="https://shop.example/api/warm" value={s.url} onChange={(e) => onChange({ ...s, url: e.target.value })} error={errors.url} mono />
        </div>
      )}
      {s.kind === "backup" && (
        <SelectField
          id={`${id}-database`}
          label="Database"
          value={s.database || undefined}
          onValueChange={(database) => onChange({ ...s, database })}
          options={databases.map((db) => ({ value: db, label: db }))}
          placeholder={databases.length === 0 ? "The project has no database service" : "Choose…"}
          error={errors.database}
        />
      )}
    </div>
  );
}
