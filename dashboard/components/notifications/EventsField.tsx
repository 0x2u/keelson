"use client";

import { CheckboxField, FieldShell } from "@/components/forms/fields";
import { KNOWN_EVENTS, toggleEvent } from "@/lib/notifications-core";

/** The events a file lists, as checkboxes in the order of the agent's list; an event the agent names that this list does not know stays, and can be unticked. */
export function EventsField({ id, label, help, selected, onChange }: { id: string; label: string; help?: string; selected: readonly string[]; onChange: (events: string[]) => void }) {
  const unknown = selected.filter((e) => !KNOWN_EVENTS.some((k) => k.value === e)).map((value) => ({ value, label: value }));
  return (
    <FieldShell id={id} label={label} group help={help}>
      <div className="grid gap-3 sm:grid-cols-2">
        {[...KNOWN_EVENTS, ...unknown].map((event) => (
          <CheckboxField
            key={event.value}
            id={`${id}-${event.value}`}
            label={event.label}
            help={<span className="font-mono">{event.value}</span>}
            checked={selected.includes(event.value)}
            onChange={(on) => onChange(toggleEvent(selected, event.value, on))}
          />
        ))}
      </div>
    </FieldShell>
  );
}
