"use client";

import { PlusIcon, SparklesIcon } from "lucide-react";
import { ConnectionPicker } from "@/components/connections/ConnectionPicker";
import { OptionList } from "@/components/new-project/OptionList";
import { ProjectCard } from "@/components/new-project/ProjectCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { Checkbox, Segmented, TextField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import type { PickerData } from "@/lib/connections-core";
import { anonymousTriggerNote, connectionNeeds, hostIssue, pickerOfType, type Option, type WizardServer } from "@/lib/new-project-wizard-core";
import type { TriggerChoice } from "@/lib/project-file-core";
import { MANUAL_STACKS, type ServiceDraft } from "@/lib/stack-detect-core";
import { cn } from "@/lib/utils";

export interface ShapeState {
  name: string;
  server: string | null;
  excluded: string[];
  hosts: Record<string, string>;
  connections: Record<string, string | null>;
  trigger: TriggerChoice;
  branch: string;
}

/** One proposed service: kept or dropped, why it was proposed, and its host when it answers HTTP. */
function ServiceCard({ service: s, included, host, onInclude, onHost }: { service: ServiceDraft; included: boolean; host: string; onInclude: (on: boolean) => void; onHost: (host: string) => void }) {
  return (
    <li data-service={s.name}>
      <Card className={cn("h-full transition-opacity", !included && "opacity-60")}>
        <div className="flex items-start gap-3 px-5 pt-4 pb-3">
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
        {included && s.routed && (
          <CardBody>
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
          {services.length === 0 ? (
            <Card>
              <EmptyState icon={<ICONS.services />} title="Nothing was recognised" description="Add what this is below, or go on and write the file by hand." />
            </Card>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {services.map((s) => (
                <ServiceCard
                  key={s.name}
                  service={s}
                  included={!state.excluded.includes(s.name)}
                  host={state.hosts[s.name] ?? ""}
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
