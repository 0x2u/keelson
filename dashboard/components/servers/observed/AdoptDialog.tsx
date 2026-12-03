"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { toast } from "sonner";
import { adoptAction } from "@/app/adopt-actions";
import type { AdoptResult } from "@/contract/types";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { projectHref } from "@/lib/nav-core";
import { adoptChoice, adoptOutcome, NEW_PROJECT, suggestedService, type AdoptTarget } from "@/lib/observed-core";

/** The select's value for "a new project": radix refuses an empty value. */
const NEW = "__new__";

/**
 * Adopts an observed container: the agent writes a service from the container's real state into a project's file, and the
 * dialog then shows the service as it was written, with the problems the agent found. The container stays as it is until the
 * service is deployed; the observation disappears once the file declares it. A read-only server disables the button.
 */
export function AdoptDialog({ serverId, container, targets, canDeploy = true }: { serverId: string; container: string; targets: AdoptTarget[]; canDeploy?: boolean }) {
  const base = useId();
  const op = useOpAction();
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState(targets[0]?.project ?? NEW_PROJECT);
  const [newProject, setNewProject] = useState("");
  const [service, setService] = useState(suggestedService(container));
  const [env, setEnv] = useState("");
  const [problem, setProblem] = useState<{ field: string; message: string } | null>(null);
  const [done, setDone] = useState<AdoptResult | null>(null);

  const target = targets.find((t) => t.project === project);
  const environments = target?.environments ?? ["production"];
  const chosenEnv = environments.includes(env) ? env : environments[0];

  function onOpenChange(next: boolean) {
    if (op.pending) return;
    setOpen(next);
    if (!next) {
      setProblem(null);
      setDone(null);
      op.clear();
    }
  }

  function submit() {
    const parsed = adoptChoice({ project, newProject, service, env: chosenEnv }, targets);
    if (!parsed.ok) {
      setProblem({ field: parsed.field, message: parsed.message });
      return;
    }
    setProblem(null);
    op.run(
      () => adoptAction(serverId, container, parsed.choice),
      (result) => {
        setDone(result);
        toast.success(adoptOutcome(result).title);
      },
    );
  }

  const outcome = done ? adoptOutcome(done) : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <GatedButton canDeploy={canDeploy} variant="secondary" size="sm" aria-label={`Adopt ${container}`}>
          <ICONS.config /> Adopt
        </GatedButton>
      </DialogTrigger>
      <DialogContent size="lg">
        <DialogHeader title={`Adopt ${container}`} description="Keelson writes a service from this container's real state into a project's file. The container keeps running as it is until the service is deployed." />
        {done && outcome ? (
          <>
            <DialogBody className="space-y-4">
              <Callout tone={outcome.errors > 0 ? "warning" : "success"} title={outcome.title}>
                {outcome.errors + outcome.warnings === 0 ? "The file has no problem." : `${outcome.errors} error${outcome.errors === 1 ? "" : "s"} and ${outcome.warnings} warning${outcome.warnings === 1 ? "" : "s"} to read below.`}
              </Callout>
              {done.issues.length > 0 && (
                <ul className="space-y-1.5 text-[13px]">
                  {done.issues.map((i, n) => (
                    <li key={`${i.path}-${n}`} className="break-words">
                      <span className="font-mono text-xs text-muted">{i.path}</span> {i.message}
                    </li>
                  ))}
                </ul>
              )}
              <CodeBlock value={done.content} label="the project file" title={`${done.project}.yaml`} className="[&_pre]:max-h-72" />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button variant="primary" asChild>
                <Link href={projectHref(done.project)}>Open {done.project}</Link>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            noValidate
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogBody className="grid gap-4">
              <SelectField
                id={`${base}-project`}
                label="Add it to"
                value={project === NEW_PROJECT ? NEW : project}
                onValueChange={(v) => setProject(v === NEW ? NEW_PROJECT : v)}
                options={[...targets.map((t) => ({ value: t.project, label: t.project })), { value: NEW, label: "A new project" }]}
                hint="The projects whose file is on this server."
              />
              {project === NEW_PROJECT && (
                <TextField id={`${base}-new`} label="New project's name" value={newProject} onChange={(e) => setNewProject(e.target.value)} error={problem?.field === "newProject" ? problem.message : undefined} mono autoComplete="off" />
              )}
              <TextField id={`${base}-service`} label="Service's name" value={service} onChange={(e) => setService(e.target.value)} error={problem?.field === "service" ? problem.message : undefined} mono autoComplete="off" />
              <SelectField
                id={`${base}-env`}
                label="Environment"
                value={chosenEnv}
                onValueChange={setEnv}
                options={environments.map((e) => ({ value: e, label: e }))}
                error={problem?.field === "env" || problem?.field === "project" ? problem.message : undefined}
              />
              <ActionError error={op.error} />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={op.pending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={op.pending}>
                Adopt {container}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
