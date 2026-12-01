"use client";

import { projectConfigVersionAction, restoreProjectConfigAction } from "@/app/project-config-actions";
import { ConfigVersions as Versions } from "@/components/config/ConfigVersions";
import type { VersionRow } from "@/lib/project-config-core";

/** The versions of the project's file. */
export function ConfigVersions({ serverId, project, versions, currentContent, baseHash, canEdit }: { serverId: string; project: string; versions: VersionRow[]; currentContent: string; baseHash: string; canEdit: boolean }) {
  return (
    <Versions
      target={{
        read: (version) => projectConfigVersionAction(serverId, project, version),
        restore: (version, hash) => restoreProjectConfigAction(serverId, project, version, hash),
        restoreEffect: "What runs changes as the file says.",
      }}
      versions={versions}
      currentContent={currentContent}
      baseHash={baseHash}
      canEdit={canEdit}
    />
  );
}
