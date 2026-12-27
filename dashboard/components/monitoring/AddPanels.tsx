"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { CheckboxField, SelectField } from "@/components/ui/form";
import { EVERYTHING, MAX_LOGS, MAX_WIDGETS, METRICS, logsOf, subjectKey, widgetKey, widgetOf, type Metric, type Subject, type Widget } from "@/lib/monitoring-core";

/** Chooses what to watch, then what to see of it: what is already on the page is ticked and stays. */
export function AddPanels({ open, onOpenChange, subjects, board, onAdd }: { open: boolean; onOpenChange: (open: boolean) => void; subjects: Subject[]; board: readonly Widget[]; onAdd: (added: Widget[]) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <Choice
          subjects={subjects}
          board={board}
          onAdd={(added) => {
            onAdd(added);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function Choice({ subjects, board, onAdd }: { subjects: Subject[]; board: readonly Widget[]; onAdd: (added: Widget[]) => void }) {
  const on = new Set(board.map(widgetKey));
  const missing = (s: Subject) => s.metrics.filter((m) => !on.has(widgetKey(widgetOf(s, m))));
  const [subject, setSubject] = useState<Subject | undefined>(() => subjects.find((s) => missing(s).length > 0) ?? subjects[0]);
  // Everything is ticked at first: one click adds it all.
  const [off, setOff] = useState<ReadonlySet<Metric>>(new Set());
  if (!subject) return null;
  const chosen = missing(subject).filter((m) => !off.has(m));
  const full = board.length + chosen.length > MAX_WIDGETS;
  const logs = logsOf(board) + Number(chosen.includes("logs")) > MAX_LOGS;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(chosen.map((m) => widgetOf(subject, m)));
      }}
    >
      <DialogHeader title="Add panels" />
      <DialogBody className="space-y-4">
        <SelectField
          id="monitor-subject"
          label="Of"
          value={subjectKey(subject)}
          onValueChange={(key) => {
            setSubject(subjects.find((s) => subjectKey(s) === key));
            setOff(new Set());
          }}
          options={subjects.map((s) => ({ value: subjectKey(s), label: s.label, hint: s.server === EVERYTHING ? undefined : (s.hint ?? "Server") }))}
        />
        <div role="group" aria-label="Panels" className="grid gap-3">
          {subject.metrics.map((m) => {
            const present = on.has(widgetKey(widgetOf(subject, m)));
            return (
              <CheckboxField
                key={m}
                id={`monitor-${m}`}
                label={METRICS[m].label}
                hint={present ? "Already on the page" : undefined}
                disabled={present}
                checked={present || !off.has(m)}
                onCheckedChange={(checked) => {
                  const next = new Set(off);
                  if (checked === true) next.delete(m);
                  else next.add(m);
                  setOff(next);
                }}
              />
            );
          })}
        </div>
        {(full || logs) && <p className="text-[13px] text-danger-text">{logs ? `The page holds ${MAX_LOGS} live logs at most. “Everything” follows every service in one.` : `The page holds ${MAX_WIDGETS} panels at most: remove some first.`}</p>}
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost">Cancel</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={chosen.length === 0 || full || logs}>
          {chosen.length > 1 ? `Add ${chosen.length} panels` : "Add"}
        </Button>
      </DialogFooter>
    </form>
  );
}
