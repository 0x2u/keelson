"use client";

import { PlusIcon, SparklesIcon } from "lucide-react";
import { ScheduleField } from "@/components/config/ScheduleFields";
import { ConnectionPicker } from "@/components/connections/ConnectionPicker";
import { OptionList } from "@/components/new-project/OptionList";
import { ProjectCard } from "@/components/new-project/ProjectCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { Checkbox, Segmented, SelectField, TextField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import type { PickerData } from "@/lib/connections-core";
import { scheduleError } from "@/lib/cron-describe";
import { canKeep } from "@/lib/kept-files-core";
import { anonymousTriggerNote, connectionNeeds, hostIssue, pickerOfType, type Option, type WizardServer } from "@/lib/new-project-wizard-core";
import type { TriggerChoice } from "@/lib/project-file-core";
import { asksRunMode, asksStart, runChoiceOf, withRunChoice, type RunChoice, type RunMode } from "@/lib/run-mode-core";
import { MANUAL_STACKS, type ServiceDraft } from "@/lib/stack-detect-core";
import { cn } from "@/lib/utils";

export interface ShapeState {
  name: string;
  server: string | null;
  excluded: string[];
  hosts: Record<string, string>;
  /** How each service runs, for those the operator said otherwise than what was found. */
  runs: Record<string, RunChoice>;
  /** The files each service keeps, as typed, for those the operator said otherwise than what was found. */
  kept: Record<string, string>;
  connections: Record<string, string | null>;
  trigger: TriggerChoice;
  branch: string;
}

const RUN_MODES: { value: RunMode; label: string }[] = [
  { value: "web", label: "All the time: it answers visitors" },
  { value: "always", label: "All the time, with no address" },
  { value: "schedule", label: "At set times" },
  { value: "manual", label: "When I start it" },
];

/** How a program of the repository runs: what was guessed, for the operator to correct. */
function RunFields({ found, choice, onChoice }: { found: ServiceDraft; choice: RunChoice; onChoice: (next: RunChoice) => void }) {
  const id = found.name;
  return (
    <>
      <SelectField
        id={`run-${id}`}
        label="Runs"
        value={choice.mode}
        options={RUN_MODES}
        // The schedule is read in the operator's own time.
        onValueChange={(mode) => onChoice({ ...choice, mode: mode as RunMode, ...(mode === "schedule" ? { timezone: choice.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone } : {}) })}
        hint={choice.mode === "schedule" || choice.mode === "manual" ? "Each run starts it, waits for it to end and keeps its output, but not the files it writes. Run now starts one at any moment." : undefined}
      />
      {choice.mode === "schedule" && <ScheduleField id={`schedule-${id}`} value={choice.schedule} onChange={(schedule) => onChoice({ ...choice, schedule })} onBlur={() => undefined} error={scheduleError(choice.schedule) ?? undefined} />}
      {asksStart(found) && choice.mode !== "web" && (
        <TextField id={`start-${id}`} label="Command" optional value={choice.start ?? ""} onChange={(e) => onChoice({ ...choice, start: e.target.value })} placeholder={found.build?.preset === "node" ? "npm start" : "python main.py"} autoComplete="off" mono />
      )}
    </>
  );
}

/** One proposed service: kept or dropped, why it was proposed, how it runs, and its host when it answers HTTP. `found` is what was proposed, `service` what the answers made of it. */
function ServiceCard({
  found,
  service: s,
  choice,
  included,
  host,
  kept,
  onInclude,
  onHost,
  onChoice,
  onKept,
}: {
  found: ServiceDraft;
  service: ServiceDraft;
  choice: RunChoice;
  included: boolean;
  host: string;
  /** The files it keeps; undefined when the server cannot keep any. */
  kept: string | undefined;
  onInclude: (on: boolean) => void;
  onHost: (host: string) => void;
  onChoice: (next: RunChoice) => void;
  onKept: (paths: string) => void;
}) {
  const asks = asksRunMode(found);
  const keeps = kept !== undefined && canKeep(s);
  return (
    <li data-service={s.name}>
      <Card className={cn("h-full transition-opacity", !included && "opacity-60")}>
        <div className="flex items-start gap-3 px-4 pt-4 pb-3">
          <Checkbox id={`keep-${s.name}`} checked={included} onCheckedChange={(on) => onInclude(on === true)} className="mt-1" aria-label={`Include ${s.name}`} />
          <div className="min-w-0 flex-1">
            <label htmlFor={`keep-${s.name}`} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-semibold text-fg">{s.name}</span>
              <Badge tone="outline">{s.kind}</Badge>
              <Badge>{s.stack}</Badge>
            </label>
            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] leading-5 text-muted">
              <SparklesIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent-text" />
              <span>{s.why}</span>
            </p>
          </div>
        </div>
        {included && (asks || s.routed || keeps) && (
          <CardBody className="grid gap-4">
            {asks && <RunFields found={found} choice={choice} onChoice={onChoice} />}
            {s.routed && (
              <TextField
                id={`host-${s.name}`}
                label="Host"
                optional
                value={host}
                onChange={(e) => onHost(e.target.value)}
                placeholder="app.example.com"
                autoComplete="off"
                mono
                error={hostIssue(host) ?? undefined}
                hint="Where visitors reach it. Empty: no route yet."
              />
            )}
            {keeps && (
              <TextField
                id={`kept-${s.name}`}
                label="Files to keep"
                optional
                value={kept}
                onChange={(e) => onKept(e.target.value)}
                placeholder="uploads/, data/app.db"
                autoComplete="off"
                mono
                hint="What the program writes: its SQLite file, the files it receives. Each deployment erases the rest. End a folder with a slash."
              />
            )}
          </CardBody>
        )}
      </Card>
    </li>
  );
}

/**
 * The step "What it is": what was found, as services the operator keeps or drops, the host of each that answers HTTP, what
 * deploys it, and the connections the services read. Every answer changes the proposed file; the file itself is the next step.
 */
export function ShapeStep({
  state,
  onState,
  servers,
  pickers,
  services,
  notes,
  triggers,
  kinds,
  onAddManual,
  anonymous = false,
}: {
  state: ShapeState;
  onState: (next: ShapeState) => void;
  servers: WizardServer[];
  /** The connection pickers' data per server: a connection is assigned to the server the file is written on. */
  pickers: Record<string, PickerData>;
  services: ServiceDraft[];
  notes: string[];
  triggers: Option[];
  kinds: Option[];
  onAddManual: (id: (typeof MANUAL_STACKS)[number]["id"]) => void;
  /** The repository was read with no GitHub connection: no push can reach Keelson, and the trigger says so. */
  anonymous?: boolean;
}) {
  const kept = services.filter((s) => !state.excluded.includes(s.name));
  const needs = connectionNeeds(kept);
  const set = (patch: Partial<ShapeState>) => onState({ ...state, ...patch });
  const target = servers.find((s) => s.id === state.server);
  const lost = target === undefined || target.keptFiles ? [] : kept.map((s) => withRunChoice(s, state.runs[s.name])).filter((s) => canKeep(s) && (s.kept ?? []).length > 0);
  const pushNote = anonymousTriggerNote(anonymous, state.trigger, state.branch);

  return (
    <div className="grid gap-10">
      <ProjectCard name={state.name} onName={(name) => set({ name })} server={state.server} onServer={(id) => set({ server: id })} servers={servers} />

      <Section
        id="found"
        title="Services"
        description={services.length === 0 ? undefined : `${kept.length} of ${services.length} kept. Each says what made Keelson propose it.`}
      >
        <div className="grid gap-4">
          {notes.map((n) => (
            <Callout key={n} tone="info">
              {n}
            </Callout>
          ))}
          {lost.length > 0 && (
            <Callout tone="warning" title={`Update the agent of ${target!.name} to keep these files`}>
              {lost.map((s) => `${s.name} writes ${s.kept!.join(", ")}`).join("; ")}. With this agent, each deployment starts them again from nothing.
            </Callout>
          )}
          {target !== undefined && !target.serviceAddress && kept.some((s) => s.stack === "redis") && (
            <Callout tone="warning" title={`Update the agent of ${target.name} to have a Redis`}>
              The project is written without it: this agent cannot give a service the address of another.
            </Callout>
          )}
          {target !== undefined && !target.mysql && kept.some((s) => s.engine === "mysql") && (
            <Callout tone="warning" title={`Update the agent of ${target.name} to have a MySQL`}>
              The project is written without it: this agent runs no MySQL.
            </Callout>
          )}
          {services.length === 0 ? (
            <Card>
              <EmptyState icon={<ICONS.services />} title="Nothing was recognised" description="Add what this is below, or go on and write the file by hand." />
            </Card>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {services.map((s) => (
                <ServiceCard
                  key={s.name}
                  found={s}
                  service={withRunChoice(s, state.runs[s.name])}
                  choice={state.runs[s.name] ?? runChoiceOf(s)}
                  onChoice={(choice) => set({ runs: { ...state.runs, [s.name]: choice } })}
                  included={!state.excluded.includes(s.name)}
                  host={state.hosts[s.name] ?? ""}
                  kept={target?.keptFiles ? (state.kept[s.name] ?? (s.kept ?? []).join(", ")) : undefined}
                  onKept={(paths) => set({ kept: { ...state.kept, [s.name]: paths } })}
                  onInclude={(on) => set({ excluded: on ? state.excluded.filter((n) => n !== s.name) : [...state.excluded, s.name] })}
                  onHost={(host) => set({ hosts: { ...state.hosts, [s.name]: host } })}
                />
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] text-muted">Add by hand:</span>
            {MANUAL_STACKS.map((m) => (
              <Button key={m.id} size="sm" title={m.hint} onClick={() => onAddManual(m.id)}>
                <PlusIcon /> {m.label}
              </Button>
            ))}
          </div>
          <OptionList label="Kinds of service" options={kinds} />
        </div>
      </Section>

      <div className={cn("grid gap-4", needs.length > 0 && "lg:grid-cols-2 lg:items-start")}>
        <Card>
          <CardHeader title="What deploys it" titleAs="h3" description="For the services built from the repository." />
          <CardBody className="grid gap-4">
            <Segmented
              label="Trigger"
              value={state.trigger.kind}
              onChange={(kind) => set({ trigger: kind === "tag" ? { kind: "tag", glob: "v*" } : { kind } })}
              options={[
                { value: "auto", label: "As suggested" },
                { value: "push", label: "Every push" },
                { value: "tag", label: "A release tag" },
                { value: "manual", label: "On demand" },
              ]}
            />
            {pushNote !== null && (
              <Callout tone="info" title="No push webhook">
                {pushNote}
              </Callout>
            )}
            {state.trigger.kind === "manual" ? null : state.trigger.kind !== "tag" ? (
              <TextField id="deploy-branch" label="Branch" value={state.branch} onChange={(e) => set({ branch: e.target.value })} autoComplete="off" mono className="max-w-xs" />
            ) : (
              <TextField id="deploy-tag" label="Tag pattern" value={state.trigger.glob} onChange={(e) => set({ trigger: { kind: "tag", glob: e.target.value } })} autoComplete="off" mono className="max-w-xs" hint="A glob: v* matches v1.2.0." />
            )}
            <OptionList label="Triggers" options={triggers} />
          </CardBody>
        </Card>

        {needs.length > 0 && (
          <Card>
            <CardHeader title="Connections" titleAs="h3" description="What the services read: their secrets stay in the connection, never in the file." />
            <CardBody className="grid gap-4">
              {needs.map((n) => {
                const data = state.server === null ? undefined : pickers[state.server];
                return data === undefined ? (
                  <p key={n.type} className="text-[13px] text-muted">
                    <span className="font-mono text-fg">{n.type}</span>: choose a server to pick a connection for {n.services.join(", ")}.
                  </p>
                ) : (
                  <ConnectionPicker
                    key={n.type}
                    id={`connection-${n.type}`}
                    label={`${n.type} connection for ${n.services.join(", ")}`}
                    data={pickerOfType(data, n.type)}
                    value={state.connections[n.type] ?? null}
                    onChange={(ref) => set({ connections: { ...state.connections, [n.type]: ref } })}
                    addLabel={`Add a ${n.type} connection`}
                    help="Without one, the file is written without it: add it to the service's uses later."
                  />
                );
              })}
            </CardBody>
          </Card>
        )}
      </div>
    </div>
  );
}
