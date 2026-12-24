"use client";

import { SearchIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { ProjectCard } from "@/components/projects/project-model";
import { AppTile } from "@/components/ui/app-tile";
import { StatusBadge, StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import {
  deploymentHref,
  environmentsHref,
  projectHref,
  projectTabHref,
} from "@/lib/nav-core";
import { cn } from "@/lib/utils";

const INNER = "relative z-10 rounded-sm font-medium hover:underline";

/** The projects as cards, a search over their names, repositories, servers and environments. A project with one service opens that service. */
export function ProjectList({ cards }: { cards: ProjectCard[] }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q === "" ? cards : cards.filter((c) => c.haystack.includes(q));
  return (
    <div className="space-y-4">
      {cards.length > 3 && (
        <div className="relative max-w-sm">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a project, a repository, a server…"
            aria-label="Find a project"
            className="pr-9 pl-9"
          />
          {query && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              onClick={() => setQuery("")}
              aria-label="Clear the search"
            >
              <XIcon />
            </Button>
          )}
        </div>
      )}
      {shown.length === 0 ? (
        <Card>
          <EmptyState
            icon={<SearchIcon />}
            title={`No project matches “${query.trim()}”`}
            description="Search looks at names, repositories, servers and environments."
            actions={
              <Button size="sm" onClick={() => setQuery("")}>
                Clear the search
              </Button>
            }
          />
        </Card>
      ) : (
        <ul
          className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
          aria-label="Projects"
        >
          {shown.map((c) => (
            <li key={c.name} data-project={c.name} className="flex">
              <ProjectTile card={c} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProjectTile({ card: c }: { card: ProjectCard }) {
  const attention = [
    ...(c.stale > 0 ? [`${c.stale} to redeploy`] : []),
    ...(c.issues > 0
      ? [`${c.issues} issue${c.issues === 1 ? "" : "s"} in its file`]
      : []),
  ];
  return (
    <Card interactive className="flex w-full flex-col">
      <div className="flex items-start gap-3 px-5 pt-5">
        <AppTile name={c.name} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] leading-6 font-semibold">
            <RowLink href={c.href}>{c.name}</RowLink>
          </h2>
          <p className="truncate text-xs text-muted">
            {c.services} service{c.services === 1 ? "" : "s"}
            {c.repo && <span className="font-mono"> · {c.repo}</span>}
          </p>
        </div>
        <StatusBadge view={c.state} />
      </div>

      <ul
        className="flex flex-wrap gap-1.5 px-5 pt-4"
        aria-label={`Environments of ${c.name}`}
      >
        {c.envs.map((e) =>
          e.kind === "template" ? (
            <li
              key={e.name}
              title="Template: makes a preview per pull request"
              className="inline-flex h-6 items-center gap-1.5 rounded-sm px-2 text-xs text-muted shadow-[inset_0_0_0_1px_var(--line-strong)] [&_svg]:size-3"
            >
              <ICONS.preview aria-hidden />
              {e.name}
              <span className="sr-only">: template</span>
            </li>
          ) : (
            <li
              key={e.name}
              title={e.view.warning ?? e.view.label}
              className="inline-flex h-6 items-center gap-1.5 rounded-sm bg-raised px-2 text-xs text-fg shadow-[inset_0_0_0_1px_var(--line)]"
            >
              <StatusDot tone={e.view.tone} live={e.view.live} />
              {e.name}
              {c.envServers[e.name] && (
                <span className="text-faint">· {c.envServers[e.name]}</span>
              )}
              <span className="sr-only">: {e.view.label}</span>
              {e.view.warning && (
                <span className="text-warning-text">· {e.view.warning}</span>
              )}
            </li>
          ),
        )}
        {c.previews > 0 && (
          <li className="inline-flex h-6 items-center">
            <Link
              href={environmentsHref(c.name)}
              className={cn(INNER, "px-1 text-xs text-accent-text")}
            >
              +{c.previews} preview{c.previews === 1 ? "" : "s"}
            </Link>
          </li>
        )}
        {c.envs.length === 0 && c.previews === 0 && (
          <li className="text-xs text-faint">No environment</li>
        )}
      </ul>

      {attention.length > 0 && (
        <p className="flex items-center gap-1.5 px-5 pt-3 text-xs font-medium text-warning-text">
          <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          {attention.join(" · ")}
        </p>
      )}

      <div className="mt-auto pt-4">
        <div className="flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 border-t px-5 py-3 text-xs text-muted">
          {c.latest ? (
            <>
              <StatusDot
                tone={c.latest.view.tone}
                live={c.latest.view.live}
                label={c.latest.view.label}
              />
              <Link
                href={deploymentHref(c.latest.id)}
                className={cn(INNER, "text-fg")}
              >
                {c.latest.service}
                {c.latest.env === "production" ? "" : ` (${c.latest.env})`}
              </Link>
              <span
                className={
                  c.latest.view.tone === "success"
                    ? "text-muted"
                    : c.latest.view.tone === "danger"
                      ? "text-danger-text"
                      : c.latest.view.tone === "warning"
                        ? "text-warning-text"
                        : "text-muted"
                }
              >
                {c.latest.view.label.toLowerCase()}
              </span>
              <RelativeTime at={c.latest.at} className="relative z-10" />
            </>
          ) : (
            <span>Never deployed</span>
          )}
          <span className="ml-auto flex items-center gap-1.5 truncate">
            <ICONS.server className="size-3.5 text-faint" aria-hidden />
            {c.servers.join(" + ")}
          </span>
        </div>
        {c.href !== projectHref(c.name) && (
          <div className="border-t px-5 py-2 text-xs">
            <Link
              href={projectTabHref(c.name, "services")}
              className={cn(INNER, "text-muted hover:text-fg")}
            >
              Project page
            </Link>
          </div>
        )}
      </div>
    </Card>
  );
}
