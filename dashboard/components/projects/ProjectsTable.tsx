import Link from "next/link";
import type { ProjectCard } from "@/components/projects/project-model";
import { StatusBadge, StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { deploymentHref, environmentsHref, projectHref } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

/** Above the row's own link, which covers the whole line. */
const INNER = "relative z-10 rounded-sm hover:text-fg hover:underline hover:underline-offset-4";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The projects, a line each: its state, its environments, the last deployment and where it runs. */
export function ProjectsTable({ cards }: { cards: readonly ProjectCard[] }) {
  return (
    <Card className="overflow-hidden">
      <Table aria-label="Projects">
        <THead>
          <TR>
            <TH>Project</TH>
            <TH className="max-sm:text-right">Status</TH>
            <TH className="max-lg:hidden">Environments</TH>
            <TH className="max-sm:hidden">Last deployment</TH>
            <TH className="max-md:hidden">Server</TH>
          </TR>
        </THead>
        <TBody>
          {cards.map((c) => (
            <Row key={c.name} card={c} />
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

function Row({ card: c }: { card: ProjectCard }) {
  const attention = [...(c.stale > 0 ? [`${c.stale} to redeploy`] : []), ...(c.issues > 0 ? [`${plural(c.issues, "issue")} in its file`] : [])];
  return (
    <TR data-project={c.name}>
      <TD className="max-w-64">
        <RowLink href={c.href} className="block truncate">
          {c.name}
        </RowLink>
        <p className="truncate text-xs text-faint">
          {c.repo ? <span className="font-mono text-[11.5px]">{c.repo}</span> : plural(c.services, "service")}
          {c.href !== projectHref(c.name) && (
            <>
              {" · "}
              <Link href={projectHref(c.name)} className={INNER}>
                project page
              </Link>
            </>
          )}
        </p>
      </TD>
      <TD className="max-sm:text-right">
        <StatusBadge view={c.state} />
        {attention.length > 0 && <p className="mt-0.5 text-xs text-warning-text">{attention.join(", ")}</p>}
      </TD>
      <TD className="max-lg:hidden">
        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label={`Environments of ${c.name}`}>
          {c.envs.map((e) =>
            e.kind === "template" ? (
              <li key={e.name} title="Template: makes a preview per pull request" className="inline-flex items-center gap-1.5 text-muted [&_svg]:size-3.5 [&_svg]:text-faint">
                <ICONS.preview aria-hidden />
                {e.name}
                <span className="sr-only">: template</span>
              </li>
            ) : (
              <li key={e.name} title={e.view.warning ?? e.view.label} className="inline-flex items-center gap-1.5 text-muted">
                <StatusDot tone={e.view.tone} live={e.view.live} className="size-1.5" />
                {e.name}
                {c.envServers[e.name] && <span className="text-faint">on {c.envServers[e.name]}</span>}
                <span className="sr-only">: {e.view.label}</span>
                {e.view.warning && <span className="text-warning-text">{e.view.warning}</span>}
              </li>
            ),
          )}
          {c.previews > 0 && (
            <li>
              <Link href={environmentsHref(c.name)} className={cn(INNER, "text-muted")}>
                {plural(c.previews, "preview")}
              </Link>
            </li>
          )}
          {c.envs.length === 0 && c.previews === 0 && <li className="text-faint">None</li>}
        </ul>
      </TD>
      <TD className="whitespace-nowrap text-muted max-sm:hidden">
        {c.latest ? (
          <>
            <Link href={deploymentHref(c.latest.id)} className={cn(INNER, "text-fg")}>
              {c.latest.service}
              {c.latest.env === "production" ? "" : ` (${c.latest.env})`}
            </Link>{" "}
            {c.latest.view.tone !== "success" && <span className={c.latest.view.tone === "danger" ? "text-danger-text" : c.latest.view.tone === "warning" ? "text-warning-text" : undefined}>{c.latest.view.label.toLowerCase()} </span>}
            <RelativeTime at={c.latest.at} className="relative z-10 text-faint" />
          </>
        ) : (
          <span className="text-faint">Never deployed</span>
        )}
      </TD>
      <TD className="text-muted max-md:hidden">{c.servers.join(", ")}</TD>
    </TR>
  );
}
