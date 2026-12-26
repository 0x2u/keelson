import { SearchIcon } from "lucide-react";
import Form from "next/form";
import { LogHits } from "@/components/service/LogHits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form";
import { TextLink } from "@/components/ui/page";
import { PillLinks } from "@/components/ui/tabs";
import type { LogSearch as Result, PastLog } from "@/contract/types";
import { hitGroups, logSearchHref, SEARCH_LEVELS, SEARCH_RANGES, searchSummary, type LogSearchSelection } from "@/lib/log-search-core";

const entries = <K extends string>(o: Record<K, string>) => Object.entries(o) as [K, string][];

/**
 * The search through every log of a service, done on its server: its form, and what it found once there is a search. The address
 * holds it, so it can be shared. `path` and `hidden` are the tab's address, split as a GET form needs it.
 */
export function LogSearch({
  selection,
  found,
  logs,
  base,
  path,
  hidden,
  name,
}: {
  selection?: LogSearchSelection;
  found?: { data: Result } | { problem: { title: string; text: string } };
  logs: readonly PastLog[];
  base: string;
  path: string;
  hidden: [string, string][];
  name: string;
}) {
  const s: LogSearchSelection = selection ?? { text: "" };
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <Form action={path} scroll={false} className="flex w-full items-center gap-2 sm:w-auto" key={s.text}>
          {[...hidden, ["find", "all"], ...(s.level ? [["level", s.level]] : []), ...(s.range ? [["range", s.range]] : [])].map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <div className="relative w-full sm:w-80">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
            <Input type="search" name="q" defaultValue={s.text} maxLength={200} placeholder="Search every log, past ones included" aria-label="Search every log of the service" className="h-8 pl-8 text-[13px]" />
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Search
          </Button>
        </Form>
        <PillLinks
          label="Level"
          items={[
            ...(selection ? [{ href: logSearchHref(base, { ...s, level: undefined }), label: "Any level", active: !s.level }] : []),
            ...entries(SEARCH_LEVELS).map(([level, label]) => ({ href: logSearchHref(base, { ...s, level }), label, active: s.level === level })),
          ]}
        />
        {selection && (
          <PillLinks
            label="Period"
            items={[
              { href: logSearchHref(base, { ...s, range: undefined }), label: "All kept", active: !s.range },
              ...entries(SEARCH_RANGES).map(([range, label]) => ({ href: logSearchHref(base, { ...s, range }), label, active: s.range === range })),
            ]}
          />
        )}
        {selection && (
          <TextLink href={base} className="ml-auto text-[13px]">
            Back to the live log
          </TextLink>
        )}
      </div>
      {found && "problem" in found && (
        <div className="border-t p-4">
          <Callout tone="warning" title={found.problem.title}>
            {found.problem.text}
          </Callout>
        </div>
      )}
      {found && "data" in found && <LogHits groups={hitGroups(found.data.lines, logs)} text={s.text} name={name} summary={searchSummary(found.data)} level={s.level !== undefined} base={base} />}
    </Card>
  );
}
