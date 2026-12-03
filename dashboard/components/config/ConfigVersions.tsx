"use client";

import { FileDiffIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DiffView } from "@/components/config/DiffView";
import { ActionError, ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardList } from "@/components/ui/card";
import { EmptyState, Spinner } from "@/components/ui/feedback";
import { Sheet, SheetContent } from "@/components/ui/overlay";
import { RelativeTime } from "@/components/ui/time";
import type { ConfigOutcome } from "@/contract/types";
import type { ActionOutcome } from "@/lib/ops/outcome";
import type { VersionRow } from "@/lib/project-config-core";

type Text = { state: "idle" } | { state: "loading" } | { state: "ready"; content: string } | { state: "error"; message: string };

/** Where the versions of one file are read and put back: Server Actions bound to a project or to the server. */
export interface VersionsTarget {
  read: (version: number) => Promise<{ ok: true; content: string } | { ok: false; error: string }>;
  restore: (version: number, baseHash: string) => Promise<ActionOutcome<ConfigOutcome>>;
  /** What a restore changes, for the confirmation: it differs by file. */
  restoreEffect: string;
}

/** How many versions show before "Show all". */
const FIRST = 6;

function Row({ target, version, currentContent, baseHash, canEdit }: { target: VersionsTarget; version: VersionRow; currentContent: string; baseHash: string; canEdit: boolean }) {
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [text, setText] = useState<Text>({ state: "idle" });
  const op = useOpAction();

  async function open() {
    setSheet(true);
    if (text.state === "ready") return;
    setText({ state: "loading" });
    const r = await target.read(version.id);
    setText(r.ok ? { state: "ready", content: r.content } : { state: "error", message: r.error });
  }

  const restore = !version.current && canEdit && (
    <GatedButton canDeploy variant="ghost" size="xs" onClick={() => setConfirm(true)}>
      <Undo2Icon />
      Restore
    </GatedButton>
  );

  return (
    <li className="grid gap-1 px-5 py-3" data-version={version.id}>
      <div className="flex items-center gap-2">
        <span className="font-mono text-[13px] font-semibold text-fg tabular">v{version.id}</span>
        {version.current && <Badge tone="success">In force</Badge>}
        <RelativeTime at={version.at} className="ml-auto text-xs text-faint" />
      </div>
      <p className="truncate text-xs text-muted">
        {version.source}
        {version.actor ? ` · ${version.actor}` : ""}
      </p>
      {version.comment && <p className="text-xs break-words text-faint">{version.comment}</p>}
      <div className="-ml-2 flex flex-wrap items-center gap-1 pt-1">
        <Button variant="ghost" size="xs" onClick={open}>
          <FileDiffIcon />
          View changes
        </Button>
        {restore}
      </div>
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent
          width="max-w-3xl"
          title={`Version ${version.id}`}
          description="What restoring it would change: the file now, then this version."
          actions={
            !version.current &&
            canEdit && (
              <GatedButton canDeploy variant="primary" size="sm" onClick={() => setConfirm(true)}>
                <Undo2Icon />
                Restore
              </GatedButton>
            )
          }
        >
          <div className="p-5">
            {text.state === "loading" && <Spinner label="Reading the version…" />}
            {text.state === "error" && <ActionError error={text.message} />}
            {text.state === "ready" && <DiffView before={currentContent} after={text.content} identical="This version is the file as it is now." />}
          </div>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Restore version ${version.id}?`}
        description={`The file becomes this version, saved as a new one. ${target.restoreEffect} Nothing is lost: you can restore the one you leave.`}
        confirmLabel={`Restore version ${version.id}`}
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => target.restore(version.id, baseHash),
            (o) => {
              toast.success(`Restored as version ${o.version}`);
              setConfirm(false);
              setSheet(false);
            },
          )
        }
      />
    </li>
  );
}

/** The versions a file has had, newest first, as a card: see what a version changes, put one back. */
export function ConfigVersions({ target, versions, currentContent, baseHash, canEdit }: { target: VersionsTarget; versions: VersionRow[]; currentContent: string; baseHash: string; canEdit: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? versions : versions.slice(0, FIRST);
  return (
    <Card>
      <CardHeader title="Versions" titleAs="h3" description="Every change is kept. See what one changes, or put it back." />
      {versions.length === 0 ? (
        <EmptyState size="row" title="No version is kept yet." />
      ) : (
        <>
          <CardList>
            {shown.map((v) => (
              <Row key={v.id} target={target} version={v} currentContent={currentContent} baseHash={baseHash} canEdit={canEdit} />
            ))}
          </CardList>
          {versions.length > FIRST && (
            <div className="border-t px-3 py-2">
              <Button variant="ghost" size="xs" onClick={() => setAll(!all)} aria-expanded={all}>
                {all ? "Show fewer" : `Show all ${versions.length}`}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
