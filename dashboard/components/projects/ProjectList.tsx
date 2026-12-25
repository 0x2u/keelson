"use client";

import { SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { ProjectCard } from "@/components/projects/project-model";
import { ProjectsTable } from "@/components/projects/ProjectsTable";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form";

/** The projects as a table, with a search over their names, repositories, servers and environments. */
export function ProjectList({ cards }: { cards: ProjectCard[] }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q === "" ? cards : cards.filter((c) => c.haystack.includes(q));
  return (
    <div className="space-y-4">
      {cards.length > 3 && (
        <div className="relative max-w-xs">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a project"
            aria-label="Find a project"
            className="pr-9 pl-8"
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
        <ProjectsTable cards={shown} />
      )}
    </div>
  );
}
