import { Badge } from "@/components/ui/badge";
import type { Option } from "@/lib/new-project-wizard-core";

/**
 * The entries of one family of the capability registry: those the wizard writes, those that exist but are set in the file, and
 * those the registry only reserves, shown greyed with "Planned" and never offered as a choice.
 */
export function OptionList({ label, options }: { label: string; options: Option[] }) {
  if (options.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <ul className="flex flex-wrap gap-1.5" aria-label={label}>
        {options.map((o) => (
          <li key={o.name} data-state={o.planned ? "planned" : o.offered ? "offered" : "file"} title={o.planned ? `Planned: ${o.summary}` : o.offered ? o.summary : `${o.summary}. Set in the file.`}>
            <Badge variant={o.planned ? "muted" : o.offered ? "outline" : "secondary"} className={o.planned ? "border-dashed opacity-60" : undefined}>
              {o.name}
              {o.planned && <span className="font-normal"> · Planned</span>}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}
