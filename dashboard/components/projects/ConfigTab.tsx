import { DeleteProjectButton } from "@/components/projects/DeleteProjectDialog";
import { ConfigVersions } from "@/components/projects/ConfigVersions";
import { ProjectConfigEditor } from "@/components/projects/ProjectConfigEditor";
import { PageSection, TableCard } from "@/components/layout";
import { Notice } from "@/components/states";
import type { ConfigDocument, ConfigVersion } from "@/contract/types";
import { fileState, versionRows } from "@/lib/project-config-core";

/** The project's file: the editor with its live check, the versions it has had, and the deletion of the project. */
export function ConfigTab({ serverId, project, doc, versions, volumes, canEdit }: { serverId: string; project: string; doc: ConfigDocument; versions: ConfigVersion[]; volumes: string[]; canEdit: boolean }) {
  const state = fileState(doc);
  return (
    <div className="space-y-10">
      {state.kind === "refused" && (
        <Notice tone="warning" title="The file on disk is not in force">
          {state.error} The agent keeps running the last good version until the file is valid again.
        </Notice>
      )}
      <ProjectConfigEditor key={doc.hash} serverId={serverId} project={project} content={doc.content} hash={doc.hash} modifiedAt={doc.modified_at} loadedIssues={doc.issues} canEdit={canEdit} />
      <PageSection title="Versions">
        <TableCard>
          <ConfigVersions serverId={serverId} project={project} versions={versionRows(versions, doc.hash)} currentContent={doc.content} baseHash={doc.hash} canEdit={canEdit} />
        </TableCard>
      </PageSection>
      <PageSection title="Delete the project">
        <div className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
          <p className="max-w-prose text-sm text-muted-foreground">Stops and removes every service of {project}, and deletes its file. Its volumes are kept or deleted as you choose.</p>
          <DeleteProjectButton serverId={serverId} project={project} volumes={volumes} canDeploy={canEdit} />
        </div>
      </PageSection>
    </div>
  );
}
