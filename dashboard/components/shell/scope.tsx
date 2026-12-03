"use client";

import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { ProjectTabId } from "@/lib/nav-core";

// What the header cannot read from the address and the page knows: the project a page belongs to when its address does not
// say it (a deployment), and the counts and dots of a project's tabs. A page sets them by rendering <ScopeOwner> or
// <ProjectTabBadges>; they let go when the page goes.

export interface TabBadges {
  counts: Partial<Record<ProjectTabId, number>>;
  attention: Partial<Record<ProjectTabId, "warning" | "danger">>;
}

interface ScopeState {
  owner: string | null;
  setOwner: (project: string | null) => void;
  badges: TabBadges | null;
  setBadges: (badges: TabBadges | null) => void;
}

const Ctx = createContext<ScopeState>({ owner: null, setOwner: () => {}, badges: null, setBadges: () => {} });

export function ScopeProvider({ children }: { children: ReactNode }) {
  const [owner, setOwner] = useState<string | null>(null);
  const [badges, setBadges] = useState<TabBadges | null>(null);
  const value = useMemo(() => ({ owner, setOwner, badges, setBadges }), [owner, badges]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useScopeState(): ScopeState {
  return useContext(Ctx);
}

/** Tells the header which project the page belongs to (a deployment's page). Draws nothing. */
export function ScopeOwner({ project }: { project: string }) {
  const { setOwner } = useContext(Ctx);
  useLayoutEffect(() => {
    setOwner(project);
    return () => setOwner(null);
  }, [project, setOwner]);
  return null;
}

/** Gives the header's project tabs their counts and attention dots. Draws nothing. */
export function ProjectTabBadges({ counts, attention }: TabBadges) {
  const { setBadges } = useContext(Ctx);
  const key = JSON.stringify({ counts, attention } satisfies TabBadges);
  useLayoutEffect(() => {
    setBadges(JSON.parse(key) as TabBadges);
    return () => setBadges(null);
  }, [key, setBadges]);
  return null;
}
