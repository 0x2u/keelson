import Link from "next/link";
import { AcceptVulnerability } from "@/components/servers/AcceptVulnerability";
import { ImageRef } from "@/components/kit/version";
import { Badge, StatusBadge, StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { Section } from "@/components/ui/page";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PillLinks } from "@/components/ui/tabs";
import { RelativeTime } from "@/components/ui/time";
import type { ImageScan, ImageUser, ImageVulnerabilities, Vulnerability } from "@/contract/types";
import { FINDINGS_SHOWN, FINDINGS_VIEWS, acceptedCount, acceptTargets, findingHref, findingsSummary, imageHref, imageStatus, sortedImages, untaggedDigest, viewFindings, type ImageSelection } from "@/lib/image-scan-core";
import { serviceHref } from "@/lib/nav-core";
import { SEVERITIES } from "@/lib/status-core";

/** The service a container serves, or its own name; the first two, then how many more. */
export function UsedBy({ users }: { users: readonly ImageUser[] }) {
  return (
    <span className="text-[13px]">
      {users.slice(0, 2).map((u, i) => (
        <span key={u.container}>
          {i > 0 && ", "}
          {u.project && u.service && u.env ? (
            <Link href={serviceHref({ project: u.project, service: u.service, env: u.env })} className="relative z-10 underline-offset-4 hover:underline">
              {u.project}/{u.service}
              {u.env === "production" ? "" : `@${u.env}`}
            </Link>
          ) : (
            <span className="font-mono text-xs">{u.container}</span>
          )}
        </span>
      ))}
      {users.length > 2 && <span className="text-muted"> and {users.length - 2} more</span>}
    </span>
  );
}

export function ImageName({ image }: { image: string }) {
  const digest = untaggedDigest(image);
  if (!digest) return <ImageRef value={image} copy={false} />;
  return (
    <span className="whitespace-nowrap" title={image}>
      <span className="font-mono text-xs text-muted">{digest}</span> <span className="text-xs text-faint">(its tag moved on)</span>
    </span>
  );
}

/** How many of one severity, and how many of those an update fixes. */
function Count({ scan, severity }: { scan: ImageScan; severity: "critical" | "high" }) {
  if (!scan.scanned_at) return <span className="text-faint">–</span>;
  const found = scan.found[severity];
  if (found === 0) return <span className="text-faint">0</span>;
  return (
    <>
      <span className="text-fg">{found.toLocaleString("en-US")}</span>
      <span className="text-muted">
        {" "}
        ({scan.fixable[severity].toLocaleString("en-US")} with a fix{acceptedCount(scan, severity) > 0 && `, ${acceptedCount(scan, severity).toLocaleString("en-US")} accepted`})
      </span>
    </>
  );
}

/** The images in use, what to update first; a row opens what its scan found. */
export function ImageScanList({ serverId, items, open }: { serverId: string; items: readonly ImageScan[]; open?: string }) {
  return (
    <Card>
      <Table>
        <THead>
          <TR>
            <TH>Image</TH>
            <TH>Result</TH>
            <TH>Critical</TH>
            <TH>High</TH>
            <TH className="hidden md:table-cell">Used by</TH>
            <TH className="hidden text-right sm:table-cell">Scanned</TH>
          </TR>
        </THead>
        <TBody>
          {sortedImages(items).map((s) => (
            <TR key={s.id} className={s.id === open ? "bg-raised/60" : undefined}>
              <TD className="max-w-72">
                <RowLink href={`${imageHref(serverId, { id: s.id, view: "fix" })}#findings`} aria-current={s.id === open ? "true" : undefined} aria-label={s.image}>
                  <ImageName image={s.image} />
                </RowLink>
              </TD>
              <TD className="whitespace-nowrap">
                <StatusText view={imageStatus(s)} />
              </TD>
              <TD className="tabular whitespace-nowrap">
                <Count scan={s} severity="critical" />
              </TD>
              <TD className="tabular whitespace-nowrap">
                <Count scan={s} severity="high" />
              </TD>
              <TD className="hidden md:table-cell">
                <UsedBy users={s.used_by} />
              </TD>
              <TD className="hidden text-right whitespace-nowrap text-muted sm:table-cell">{s.scanned_at ? <RelativeTime at={s.scanned_at} className="relative z-10" /> : "Not yet"}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

/** Which services accept a vulnerability, and why; "Accepted" only when every one that runs the image does. */
function Acceptances({ v }: { v: Vulnerability }) {
  if (!v.acceptances?.length) return null;
  return (
    <ul className="mt-1 grid gap-0.5 text-[13px] text-muted">
      {v.accepted && (
        <li>
          <Badge tone="muted">Accepted</Badge>
        </li>
      )}
      {v.acceptances.map((a) => (
        <li key={`${a.project}/${a.service}@${a.env}`} className="[overflow-wrap:anywhere]">
          {!v.accepted && "Accepted by "}
          {a.project}/{a.service}
          {a.env === "production" ? "" : `@${a.env}`}
          {a.until && ` until ${a.until}`}: {a.reason}
        </li>
      ))}
    </ul>
  );
}

/** What the scan of one image found: by default what an update of the image would fix. */
export function ImageFindings({ serverId, result, selection, canDeploy }: { serverId: string; result: ImageVulnerabilities; selection: ImageSelection; canDeploy: boolean }) {
  const { image } = result;
  // An agent that counts no accepted vulnerabilities is too old to read them in a project's file.
  const canAccept = image.accepted_fixable !== undefined && image.used_by.some((u) => u.project);
  const matching = viewFindings(result.items, selection.view);
  return (
    <Section
      id="findings"
      className="scroll-mt-32"
      title={`Vulnerabilities of ${untaggedDigest(image.image) ?? image.image}`}
      description={image.scanned_at ? [findingsSummary(matching.length, selection.view, result.truncated), image.os && `Made from ${image.os}.`].filter(Boolean).join(" ") : undefined}
      actions={<PillLinks label="Vulnerabilities shown" items={FINDINGS_VIEWS.map((v) => ({ href: `${imageHref(serverId, { id: image.id, view: v.id })}#findings`, label: v.label, active: v.id === selection.view }))} />}
    >
      <div className="grid gap-4">
        {image.error && (
          <Callout tone="warning" title="The last scan did not work">
            {image.error} {image.scanned_at ? "What the one before found is below. " : ""}It is tried again every hour.
          </Callout>
        )}
        {image.scanned_at && (
          <Card>
            {matching.length === 0 ? (
              <EmptyState size="row" title={selection.view === "fix" ? "Nothing an update of this image would fix." : "Nothing found."} />
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH>Severity</TH>
                    <TH>Vulnerability</TH>
                    <TH>Package</TH>
                    <TH>Installed</TH>
                    <TH>Fixed in</TH>
                    {canAccept && <TH aria-label="Actions" />}
                  </TR>
                </THead>
                <TBody>
                  {matching.slice(0, FINDINGS_SHOWN).map((v) => {
                    const href = findingHref(v);
                    const targets = canAccept ? acceptTargets(image.used_by, v) : [];
                    return (
                      <TR key={`${v.id} ${v.package} ${v.installed} ${v.path ?? ""}`}>
                        <TD className="align-top">
                          <StatusBadge view={SEVERITIES[v.severity]} />
                        </TD>
                        <TD className="min-w-64 align-top">
                          {href ? (
                            <a href={href} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-accent-text underline-offset-4 hover:underline">
                              {v.id}
                            </a>
                          ) : (
                            <span className="font-mono text-xs">{v.id}</span>
                          )}
                          {v.title && <div className="mt-0.5 text-[13px] text-muted [overflow-wrap:anywhere]">{v.title}</div>}
                          <Acceptances v={v} />
                        </TD>
                        <TD className="align-top font-mono text-xs">
                          {v.package}
                          {v.path && <div className="mt-0.5 text-faint [overflow-wrap:anywhere]">{v.path}</div>}
                        </TD>
                        <TD className="align-top font-mono text-xs [overflow-wrap:anywhere]">{v.installed}</TD>
                        <TD className="align-top font-mono text-xs [overflow-wrap:anywhere]">{v.fixed ?? <span className="font-sans text-faint">No fix yet</span>}</TD>
                        {canAccept && <TD className="text-right align-top">{targets.length > 0 && <AcceptVulnerability serverId={serverId} id={v.id} targets={targets} canDeploy={canDeploy} />}</TD>}
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            )}
          </Card>
        )}
      </div>
    </Section>
  );
}
