import Link from "next/link";
import { ImageName, UsedBy } from "@/components/servers/ImageScans";
import { TurnOnImageUpdates } from "@/components/servers/ImageUpdatePolicy";
import { StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { ImageUpdate } from "@/contract/types";
import { listedUpdates, offeredPolicies, policiesOf, policyService, policyText, runsManagedDatabases, unlistedSummary } from "@/lib/image-updates-core";
import { databasesHref } from "@/lib/database-view-core";
import { deploymentHref } from "@/lib/nav-core";

function Available({ update, serverId }: { update: ImageUpdate; serverId: string }) {
  const { newer, rebuilt, major, error } = update;
  return (
    <div className="grid gap-0.5 text-[13px]">
      {newer && <span className="font-mono text-xs text-fg">{newer}</span>}
      {!newer && rebuilt && <span className="text-fg">The same tag, built again</span>}
      {major && (
        <span className="text-muted">
          {(newer || rebuilt) && "Next major: "}
          <span className="font-mono text-xs">{major}</span>
        </span>
      )}
      {rebuilt && runsManagedDatabases(update) && (
        <Link href={databasesHref(serverId)} className="relative z-10 justify-self-start text-muted underline underline-offset-4">
          Update it in Databases
        </Link>
      )}
      {error && <span className="text-muted [overflow-wrap:anywhere]">{error}. It is asked again every hour.</span>}
    </div>
  );
}

/** What the services of an image do with its updates, a line each, and the offer to those that do nothing. */
function Policies({ update, serverId, canDeploy }: { update: ImageUpdate; serverId: string; canDeploy: boolean }) {
  return (
    <div className="grid min-w-52 justify-items-start gap-0.5 text-[13px]">
      {policiesOf(update).map((p) => (
        <span key={`${p.project}/${p.service}@${p.env}`} className="text-muted">
          <span className="text-fg">{policyService(p)}</span> {policyText(p, update.image)}
          {p.at && (
            <>
              {" "}
              (<RelativeTime at={p.at} />)
            </>
          )}
          {p.deployment_id && (
            <>
              {" · "}
              <Link href={deploymentHref(p.deployment_id, serverId)} className="relative z-10 underline underline-offset-4">
                deployment
              </Link>
            </>
          )}
        </span>
      ))}
      {canDeploy && offeredPolicies(update).map((p) => <TurnOnImageUpdates key={`${p.project}/${p.service}@${p.env}`} serverId={serverId} policy={p} canDeploy={canDeploy} />)}
    </div>
  );
}

/** The images an update exists for, what to take first; the others are counted under the table. */
export function ImageUpdateList({ items, serverId, canDeploy }: { items: readonly ImageUpdate[]; serverId: string; canDeploy: boolean }) {
  const listed = listedUpdates(items);
  const rest = unlistedSummary(items);
  if (items.length === 0) {
    return (
      <Card>
        <EmptyState size="row" title="The images of the containers that run here are checked within a minute." />
      </Card>
    );
  }
  return (
    <div className="grid gap-2">
      <Card>
        {listed.length === 0 ? (
          <EmptyState size="row" title="No update found." />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Image</TH>
                <TH>Update</TH>
                <TH>Available</TH>
                <TH className="hidden md:table-cell">Used by</TH>
                <TH className="hidden text-right sm:table-cell">Checked</TH>
              </TR>
            </THead>
            <TBody>
              {listed.map(({ update, status }) => (
                <TR key={`${update.id} ${update.image}`}>
                  <TD className="max-w-72">
                    <ImageName image={update.image} />
                  </TD>
                  <TD className="whitespace-nowrap">
                    <StatusText view={status} />
                  </TD>
                  <TD>
                    <Available update={update} serverId={serverId} />
                    <Policies update={update} serverId={serverId} canDeploy={canDeploy} />
                  </TD>
                  <TD className="hidden md:table-cell">
                    <UsedBy users={update.used_by} />
                  </TD>
                  <TD className="hidden text-right whitespace-nowrap text-muted sm:table-cell">{update.checked_at ? <RelativeTime at={update.checked_at} /> : "Not yet"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {rest && <p className="px-1 text-[13px] text-muted">{listed.length > 0 ? `Not listed: ${rest}.` : `${rest}.`}</p>}
    </div>
  );
}
