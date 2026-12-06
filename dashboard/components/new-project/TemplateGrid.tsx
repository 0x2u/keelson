import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { RowLink } from "@/components/ui/table";
import { templateHref, templateNeeds } from "@/lib/templates-core";
import { TEMPLATES } from "@/lib/templates-data";

/** The templates as cards, each a link to its review step: what the app is, what it needs, and the exact image it runs. */
export function TemplateGrid({ server }: { server?: string }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="templates">
      {TEMPLATES.map((t) => (
        <li key={t.id} className="flex" data-template={t.id}>
          <Card interactive className="flex flex-1 flex-col gap-3 p-5">
            <div className="grid gap-1.5">
              <h2 className="text-base font-semibold">
                <RowLink href={templateHref({ template: t.id, ...(server ? { server } : {}) })}>{t.name}</RowLink>
              </h2>
              <p className="text-[13px] leading-5 text-muted">{t.summary}</p>
            </div>
            <ul aria-label={`What ${t.name} needs`} className="flex flex-wrap gap-1.5">
              {templateNeeds(t).map((need) => (
                <li key={need}>
                  <Badge tone="outline">{need}</Badge>
                </li>
              ))}
            </ul>
            <p className="mt-auto truncate pt-1 font-mono text-xs text-faint">{t.image}</p>
          </Card>
        </li>
      ))}
    </ul>
  );
}
