import { ImageName, UsedBy } from "@/components/servers/ImageScans";
import { StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { ImageUpdate } from "@/contract/types";
import { listedUpdates, unlistedSummary } from "@/lib/image-updates-core";

function Available({ update }: { update: ImageUpdate }) {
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
      {error && <span className="text-muted [overflow-wrap:anywhere]">{error}. It is asked again every hour.</span>}
    </div>
  );
}

/** The images an update exists for, what to take first; the others are counted under the table. */
export function ImageUpdateList({ items }: { items: readonly ImageUpdate[] }) {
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
                    <Available update={update} />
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
