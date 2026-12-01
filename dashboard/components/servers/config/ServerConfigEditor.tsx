"use client";

import { saveServerConfigAction, validateServerConfigAction } from "@/app/server-config-actions";
import { ConfigEditor } from "@/components/config/ConfigEditor";
import type { Issue } from "@/contract/types";

/** The server's file in the generic editor, checked and saved through the server's own actions. */
export function ServerConfigEditor({ serverId, content, hash, modifiedAt, loadedIssues, canEdit }: { serverId: string; content: string; hash: string; modifiedAt: string; loadedIssues: Issue[]; canEdit: boolean }) {
  return (
    <ConfigEditor
      target={{
        check: (text) => validateServerConfigAction(serverId, text),
        save: (text, baseHash, force) => saveServerConfigAction(serverId, text, baseHash, undefined, force),
      }}
      label="Configuration of the server"
      content={content}
      hash={hash}
      modifiedAt={modifiedAt}
      loadedIssues={loadedIssues}
      canEdit={canEdit}
    />
  );
}
