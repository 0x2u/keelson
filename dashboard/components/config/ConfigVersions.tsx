"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DiffView } from "@/components/config/DiffView";
import { GatedButton } from "@/components/GatedButton";
import { RelativeTime } from "@/components/relative-time";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOpAction } from "@/components/useOpAction";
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

  return (
    <TableRow>
      <TableCell className="tabular-nums">
        v{version.id} {version.current && <Badge variant="success">In force</Badge>}
      </TableCell>
      <TableCell>
        <RelativeTime at={version.at} />
      </TableCell>
      <TableCell>
        {version.source}
        {version.actor ? ` · ${version.actor}` : ""}
        {version.comment && <p className="text-xs text-muted-foreground">{version.comment}</p>}
      </TableCell>
      <TableCell className="space-x-1 text-right">
        <Button variant="ghost" size="sm" onClick={open}>
          View changes
        </Button>
        {!version.current && canEdit && (
          <GatedButton canDeploy variant="ghost" size="sm" onClick={() => setConfirm(true)}>
            Restore
          </GatedButton>
        )}
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
            <SheetHeader>
              <SheetTitle>Version {version.id}</SheetTitle>
              <SheetDescription>What restoring it would change: the file now, then this version.</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">
              {text.state === "loading" && <p className="text-sm text-muted-foreground">Reading the version…</p>}
              {text.state === "error" && <p className="text-sm text-destructive">{text.message}</p>}
              {text.state === "ready" && <DiffView before={currentContent} after={text.content} identical="This version is the file as it is now." />}
            </div>
          </SheetContent>
        </Sheet>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title={`Restore version ${version.id}?`}
          description={`The file becomes this version, saved as a new one. ${target.restoreEffect} Nothing is lost: you can restore the one you leave.`}
          confirmLabel="Restore"
          pending={op.pending}
          error={op.error}
          onConfirm={() =>
            op.run(
              () => target.restore(version.id, baseHash),
              (o) => {
                toast.success(`Restored as version ${o.version}`);
                setConfirm(false);
              },
            )
          }
        />
      </TableCell>
    </TableRow>
  );
}

/** The versions a file has had, newest first: see what a version changes, put one back. */
export function ConfigVersions({ target, versions, currentContent, baseHash, canEdit }: { target: VersionsTarget; versions: VersionRow[]; currentContent: string; baseHash: string; canEdit: boolean }) {
  if (versions.length === 0) return <p className="p-4 text-sm text-muted-foreground">No version is kept yet.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Version</TableHead>
          <TableHead>When</TableHead>
          <TableHead>From</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {versions.map((v) => (
          <Row key={v.id} target={target} version={v} currentContent={currentContent} baseHash={baseHash} canEdit={canEdit} />
        ))}
      </TableBody>
    </Table>
  );
}
