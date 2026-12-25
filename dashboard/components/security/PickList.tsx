"use client";

import { Checkbox } from "@/components/ui/form";

export function PickList({ options, chosen, onChange, empty }: { options: { value: string; label: string }[]; chosen: string[]; onChange: (next: string[]) => void; empty: string }) {
  if (options.length === 0) return <p className="text-[13px] text-muted">{empty}</p>;
  return (
    <ul className="grid gap-1 rounded-lg bg-sunken p-2 shadow-[inset_0_0_0_1px_var(--line)] sm:grid-cols-2">
      {options.map((o) => (
        <li key={o.value}>
          <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-raised">
            <Checkbox checked={chosen.includes(o.value)} onCheckedChange={(next) => onChange(next === true ? [...chosen, o.value] : chosen.filter((x) => x !== o.value))} aria-label={o.label} />
            <span className="font-mono">{o.label}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}
