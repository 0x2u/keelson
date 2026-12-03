"use client";

import { CheckboxField, Field } from "@/components/ui/form";
import { KNOWN_EVENTS, toggleEvent } from "@/lib/notifications-core";

/** The events a file lists, as checkboxes in the order of the agent's list; an event the agent names that this list does not know stays, and can be unticked. */
export function EventsField({ id, label, help, selected, onChange }: { id: string; label: string; help?: string; selected: readonly string[]; onChange: (events: string[]) => void }) {
  const unknown = selected.filter((e) => !KNOWN_EVENTS.some((k) => k.value === e)).map((value) => ({ value, label: value }));
  const all = [...KNOWN_EVENTS, ...unknown];
  return (
    <Field
      id={id}
      label={label}
      group
      hint={help}
      aside={
        <span className="flex items-center gap-3 text-xs font-normal">
          <span className="tabular text-faint">
            {selected.length} of {all.length}
          </span>
          <button type="button" className="rounded-sm text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent" onClick={() => onChange(all.map((e) => e.value))}>
            All
          </button>
          <button type="button" className="rounded-sm text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent" onClick={() => onChange([])}>
            None
          </button>
        </span>
      }
    >
      <div className="grid gap-x-6 gap-y-3 rounded-xl bg-sunken/60 p-4 shadow-[inset_0_0_0_1px_var(--line)] sm:grid-cols-2">
        {all.map((event) => (
          <CheckboxField
            key={event.value}
            id={`${id}-${event.value}`}
            label={event.label}
            hint={<span className="font-mono text-[11.5px]">{event.value}</span>}
            checked={selected.includes(event.value)}
            onCheckedChange={(on) => onChange(toggleEvent(selected, event.value, on === true))}
          />
        ))}
      </div>
    </Field>
  );
}
