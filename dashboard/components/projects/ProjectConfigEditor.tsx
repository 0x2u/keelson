"use client";

import { saveProjectConfigAction, validateProjectConfigAction } from "@/app/project-config-actions";
import { ConfigEditor } from "@/components/config/ConfigEditor";
import type { Issue } from "@/contract/types";

/** The project's file in the generic editor, checked and saved through the project's own actions. */
export function ProjectConfigEditor({ serverId, project, content, hash, modifiedAt, loadedIssues, canEdit }: { serverId: string; project: string; content: string; hash: string; modifiedAt: string; loadedIssues: Issue[]; canEdit: boolean }) {
  return (
    <ConfigEditor
      target={{
        check: (text) => validateProjectConfigAction(serverId, project, text),
        save: (text, baseHash, force) => saveProjectConfigAction(serverId, project, text, baseHash, undefined, force),
      }}
      label={`Configuration of ${project}`}
      content={content}
      hash={hash}
      modifiedAt={modifiedAt}
      loadedIssues={loadedIssues}
      canEdit={canEdit}
    />
  );
}
