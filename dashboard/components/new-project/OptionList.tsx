import { Badge } from "@/components/ui/badge";
import type { Option } from "@/lib/new-project-wizard-core";
import { cn } from "@/lib/utils";

/**
 * The entries of one family of the capability registry: those the wizard writes, those that exist but are set in the file, and
 * those the registry only reserves, shown faded with "Planned" and never offered as a choice.
 */
export function OptionList({ label, options, className }: { label: string; options: Option[]; className?: string }) {
  if (options.length === 0) return null;
  return (
    <div className={cn("grid gap-1.5", className)}>
      <p className="text-xs font-medium text-faint">{label}</p>
      <ul className="flex flex-wrap gap-1.5" aria-label={label}>
        {options.map((o) => (
          <li key={o.name} data-state={o.planned ? "planned" : o.offered ? "offered" : "file"} title={o.planned ? `Planned: ${o.summary}` : o.offered ? o.summary : `${o.summary}. Set in the file.`}>
            <Badge tone={o.offered ? "accent" : "outline"} className={cn("font-mono text-[11px]", o.planned && "opacity-60 [border-style:dashed]")}>
              {o.name}
              {o.planned && <span className="font-sans font-normal">· Planned</span>}
              {!o.planned && !o.offered && <span className="font-sans font-normal text-faint">· in the file</span>}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}
