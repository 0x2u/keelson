"use client";

import { restoreServerConfigAction, serverConfigVersionAction } from "@/app/server-config-actions";
import { ConfigVersions } from "@/components/config/ConfigVersions";
import type { VersionRow } from "@/lib/project-config-core";

/** The versions of the server's file. */
export function ServerConfigVersions({ serverId, versions, currentContent, baseHash, canEdit }: { serverId: string; versions: VersionRow[]; currentContent: string; baseHash: string; canEdit: boolean }) {
  return (
    <ConfigVersions
      target={{
        read: (version) => serverConfigVersionAction(serverId, version),
        restore: (version, hash) => restoreServerConfigAction(serverId, version, hash),
        restoreEffect: "The platform, the proxy and the connections change as the file says.",
      }}
      versions={versions}
      currentContent={currentContent}
      baseHash={baseHash}
      canEdit={canEdit}
    />
  );
}
