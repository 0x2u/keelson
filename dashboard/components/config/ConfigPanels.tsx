"use client";

import { Allowed } from "@/components/kit/access";
import { ConfigEditor } from "@/components/config/ConfigEditor";
import { ConfigVersions } from "@/components/config/ConfigVersions";
import { DeleteProjectButton } from "@/components/config/DeleteProjectButton";
import { projectConfigVersionAction, restoreProjectConfigAction, saveProjectConfigAction, validateProjectConfigAction } from "@/app/project-config-actions";
import { restoreServerConfigAction, saveServerConfigAction, serverConfigVersionAction, validateServerConfigAction } from "@/app/server-config-actions";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import type { ConfigDocument, ConfigVersion } from "@/contract/types";
import { fileState, versionRows } from "@/lib/project-config-core";

/** Where the file on disk stands when it is not simply in force. */
function FileStateNotice({ doc }: { doc: ConfigDocument }) {
  const state = fileState(doc);
  if (state.kind === "refused") {
    return (
      <Callout tone="warning" title="The file on disk is not in force">
        {state.error} The agent keeps running the last good version until the file is valid again.
      </Callout>
    );
  }
  if (state.kind === "applying") {
    return (
      <Callout tone="info" role="status" title="Being applied">
        The agent has this file and has not put it in force yet.
      </Callout>
    );
  }
  return null;
}

/** The project's file: the editor with its live check, the versions it has had, and the deletion of the project. */
export function ProjectConfigPanel({ serverId, project, doc, versions, volumes, canEdit, line }: { serverId: string; project: string; doc: ConfigDocument; versions: ConfigVersion[]; volumes: string[]; canEdit: boolean; line?: number }) {
  return (
    <div className="grid gap-4">
      <FileStateNotice doc={doc} />
      <ConfigEditor
        target={{
          check: (text) => validateProjectConfigAction(serverId, project, text),
          save: (text, baseHash, force) => saveProjectConfigAction(serverId, project, text, baseHash, undefined, force),
        }}
        label={`Configuration of ${project}`}
        title={`${project}.yaml`}
        content={doc.content}
        hash={doc.hash}
        modifiedAt={doc.modified_at}
        loadedIssues={doc.issues}
        canEdit={canEdit}
        line={line}
        aside={
          <>
            <ConfigVersions
              target={{
                read: (version) => projectConfigVersionAction(serverId, project, version),
                restore: (version, hash) => restoreProjectConfigAction(serverId, project, version, hash),
                restoreEffect: "What runs changes as the file says.",
              }}
              versions={versionRows(versions, doc.hash)}
              currentContent={doc.content}
              baseHash={doc.hash}
              canEdit={canEdit}
            />
            <Allowed role="admin">
              <Card className="shadow-[0_0_0_1px_color-mix(in_oklab,var(--danger)_28%,transparent)]">
                <CardHeader title="Delete the project" titleAs="h3" description={`Stops and removes every service of ${project}, and deletes its file. Its volumes are kept or deleted as you choose.`} />
                <CardBody>
                  <DeleteProjectButton serverId={serverId} project={project} volumes={volumes} canDeploy={canEdit} />
                </CardBody>
              </Card>
            </Allowed>
          </>
        }
      />
    </div>
  );
}

/** The server's own file (platform, proxy, connections, notification channels), with its versions. */
export function ServerConfigPanel({ serverId, doc, versions, versionsError, canEdit }: { serverId: string; doc: ConfigDocument; versions: ConfigVersion[]; versionsError?: string; canEdit: boolean }) {
  return (
    <div className="grid gap-4">
      <FileStateNotice doc={doc} />
      <ConfigEditor
        target={{
          check: (text) => validateServerConfigAction(serverId, text),
          save: (text, baseHash, force) => saveServerConfigAction(serverId, text, baseHash, undefined, force),
        }}
        label="Configuration of the server"
        title="server.yaml"
        content={doc.content}
        hash={doc.hash}
        modifiedAt={doc.modified_at}
        loadedIssues={doc.issues}
        canEdit={canEdit}
        aside={
          versionsError !== undefined ? (
            <Callout tone="danger" title="Could not load the versions">
              {versionsError}
            </Callout>
          ) : (
            <ConfigVersions
              target={{
                read: (version) => serverConfigVersionAction(serverId, version),
                restore: (version, hash) => restoreServerConfigAction(serverId, version, hash),
                restoreEffect: "The platform, the proxy and the connections change as the file says.",
              }}
              versions={versionRows(versions, doc.hash)}
              currentContent={doc.content}
              baseHash={doc.hash}
              canEdit={canEdit}
            />
          )
        }
      />
    </div>
  );
}
