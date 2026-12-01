"use client";

import { PlusIcon } from "lucide-react";
import { ConnectionPicker } from "@/components/connections/ConnectionPicker";
import { CheckboxField, SegmentedControl, TextField } from "@/components/forms/fields";
import { ProjectCard } from "@/components/new-project/ProjectCard";
import { OptionList } from "@/components/new-project/OptionList";
import { Notice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { PickerData } from "@/lib/connections-core";
import { connectionNeeds, hostIssue, pickerOfType, type Option, type WizardServer } from "@/lib/new-project-wizard-core";
import type { TriggerChoice } from "@/lib/project-file-core";
import { MANUAL_STACKS, type ServiceDraft } from "@/lib/stack-detect-core";

export interface ShapeState {
  name: string;
  server: string | null;
  excluded: string[];
  hosts: Record<string, string>;
  connections: Record<string, string | null>;
  trigger: TriggerChoice;
  branch: string;
}

/**
 * The second step: what was found, as services the operator keeps or drops, the host of each that answers HTTP, what deploys
 * it, and the connections the services read. Every answer changes the proposed file; the file itself is the next step.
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
}) {
  const kept = services.filter((s) => !state.excluded.includes(s.name));
  const needs = connectionNeeds(kept);
  const set = (patch: Partial<ShapeState>) => onState({ ...state, ...patch });

  return (
    <div className="grid max-w-3xl gap-6">
      <ProjectCard name={state.name} onName={(name) => set({ name })} server={state.server} onServer={(id) => set({ server: id })} servers={servers} />

      <section aria-labelledby="found" className="space-y-3">
        <h2 id="found" className="text-base font-semibold">
          Services
        </h2>
        {notes.map((n) => (
          <Notice key={n} tone="info">
            {n}
          </Notice>
        ))}
        {services.length === 0 && <p className="text-sm text-muted-foreground">Nothing was recognised. Add what this is, or go on and write the file by hand.</p>}
        <ul className="grid gap-3">
          {services.map((s) => {
            const included = !state.excluded.includes(s.name);
            return (
              <li key={s.name} data-service={s.name}>
                <Card className={included ? undefined : "opacity-60"}>
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-mono">{s.name}</span>
                      <Badge variant="outline">{s.kind}</Badge>
                      <Badge variant="muted">{s.stack}</Badge>
                    </CardTitle>
                    <CardDescription>{s.why}</CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-3">
                    <CheckboxField id={`keep-${s.name}`} label="Include this service" checked={included} onChange={(on) => set({ excluded: on ? state.excluded.filter((n) => n !== s.name) : [...state.excluded, s.name] })} />
                    {included && s.routed && (
                      <TextField id={`host-${s.name}`} label="Host" optional value={state.hosts[s.name] ?? ""} onChange={(host) => set({ hosts: { ...state.hosts, [s.name]: host } })} placeholder="app.example.com" mono error={hostIssue(state.hosts[s.name] ?? "") ?? undefined} help="Where visitors reach it. Empty: no route yet." />
                    )}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">Add by hand:</span>
          {MANUAL_STACKS.map((m) => (
            <Button key={m.id} variant="outline" size="sm" title={m.hint} onClick={() => onAddManual(m.id)}>
              <PlusIcon /> {m.label}
            </Button>
          ))}
        </div>
        <OptionList label="Kinds of service" options={kinds} />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>What deploys it</CardTitle>
          <CardDescription>For the services built from the repository.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <SegmentedControl
            label="Trigger"
            value={state.trigger.kind}
            onChange={(kind) => set({ trigger: kind === "tag" ? { kind: "tag", glob: "v*" } : { kind: kind === "push" ? "push" : "auto" } })}
            options={[
              { value: "auto", label: "As suggested" },
              { value: "push", label: "Every push" },
              { value: "tag", label: "A release tag" },
            ]}
          />
          {state.trigger.kind !== "tag" && <TextField id="deploy-branch" label="Branch" value={state.branch} onChange={(branch) => set({ branch })} mono className="max-w-xs" />}
          {state.trigger.kind === "tag" && <TextField id="deploy-tag" label="Tag pattern" value={state.trigger.glob} onChange={(glob) => set({ trigger: { kind: "tag", glob } })} mono className="max-w-xs" help="A glob: v* matches v1.2.0." />}
          <OptionList label="Triggers" options={triggers} />
        </CardContent>
      </Card>

      {needs.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Connections</CardTitle>
            <CardDescription>What the services read: their secrets stay in the connection, never in the file.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {needs.map((n) => {
              const data = state.server === null ? undefined : pickers[state.server];
              return data === undefined ? (
                <p key={n.type} className="text-sm text-muted-foreground">
                  {n.type}: choose a server to pick a connection for {n.services.join(", ")}.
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
          </CardContent>
        </Card>
      )}
    </div>
  );
}
