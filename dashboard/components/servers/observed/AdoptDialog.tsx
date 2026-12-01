"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { toast } from "sonner";
import { adoptAction } from "@/app/adopt-actions";
import { SelectField, TextField } from "@/components/forms/fields";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import type { AdoptResult } from "@/contract/types";
import { projectHref } from "@/lib/nav-core";
import { adoptChoice, adoptOutcome, NEW_PROJECT, suggestedService, type AdoptTarget } from "@/lib/observed-core";

/**
 * Adopts an observed container: the agent writes a service from the container's real state into a project's file, and the
 * dialog then shows the service as it was written, with the problems the agent found. The container stays as it is until the
 * service is deployed; the observation disappears once the file declares it.
 */
export function AdoptDialog({ serverId, container, targets }: { serverId: string; container: string; targets: AdoptTarget[] }) {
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
        <Button variant="ghost" size="sm" aria-label={`Adopt ${container}`}>
          Adopt
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Adopt {container}</DialogTitle>
          <DialogDescription>Keelson writes a service from this container&apos;s real state into a project&apos;s file. The container keeps running as it is until the service is deployed.</DialogDescription>
        </DialogHeader>

        {done && outcome ? (
          <div className="space-y-3">
            <Notice tone={outcome.errors > 0 ? "warning" : "info"} title={outcome.title}>
              {outcome.errors + outcome.warnings === 0 ? "The file has no problem." : `${outcome.errors} error${outcome.errors === 1 ? "" : "s"} and ${outcome.warnings} warning${outcome.warnings === 1 ? "" : "s"} to read below.`}
            </Notice>
            {done.issues.length > 0 && (
              <ul className="space-y-1 text-sm">
                {done.issues.map((i, n) => (
                  <li key={`${i.path}-${n}`} className="break-words">
                    <span className="font-mono text-xs">{i.path}</span> {i.message}
                  </li>
                ))}
              </ul>
            )}
            <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">{done.content}</pre>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
              <Button asChild>
                <Link href={projectHref(done.project)}>Open {done.project}</Link>
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            noValidate
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {op.error && (
              <Notice title="Not adopted">
                {op.error}
                <StepUpAction error={op.error} />
              </Notice>
            )}
            <SelectField
              id={`${base}-project`}
              label="Add it to"
              value={project}
              onChange={setProject}
              options={[...targets.map((t) => ({ value: t.project, label: t.project })), { value: NEW_PROJECT, label: "A new project" }]}
              help="The projects whose file is on this server."
            />
            {project === NEW_PROJECT && (
              <TextField id={`${base}-new`} label="New project's name" value={newProject} onChange={setNewProject} error={problem?.field === "newProject" ? problem.message : undefined} required mono />
            )}
            <TextField id={`${base}-service`} label="Service's name" value={service} onChange={setService} error={problem?.field === "service" ? problem.message : undefined} required mono />
            <SelectField
              id={`${base}-env`}
              label="Environment"
              value={chosenEnv}
              onChange={setEnv}
              options={environments.map((e) => ({ value: e, label: e }))}
              error={problem?.field === "env" ? problem.message : undefined}
            />
            <DialogFooter>
              <Button type="button" variant="outline" disabled={op.pending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={op.pending}>
                Adopt
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
