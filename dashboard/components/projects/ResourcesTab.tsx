import Link from "next/link";
import { INLINE_LINK, PageSection, TableCard } from "@/components/layout";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { serviceHref } from "@/lib/nav-core";
import { resourcesOf } from "@/lib/project-view-core";
import type { Placement } from "@/lib/projects-core";
import { declaredStatus } from "@/lib/secrets-panel-core";
import { serviceStatus } from "@/lib/status-core";
import type { SecretInfo } from "@/contract/types";

/** What the project owns besides its services: volumes (data that outlives a container), databases, and the secrets it declares. */
export function ResourcesTab({ placement, secrets }: { placement: Placement; secrets: SecretInfo[] }) {
  const res = resourcesOf(placement);
  const declared = declaredStatus(res.secrets, secrets, placement.project.name);
  return (
    <div className="space-y-10">
      <PageSection title="Databases">
        {res.databases.length === 0 ? (
          <p className="text-sm text-muted-foreground">This project has no database.</p>
        ) : (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Database</TableHead>
                  <TableHead>Environment</TableHead>
                  <TableHead>Engine</TableHead>
                  <TableHead>State</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {res.databases.map((d) => (
                  <TableRow key={`${d.service}@${d.env}`}>
                    <TableCell>
                      <Link href={serviceHref(d.ref)} className={INLINE_LINK}>
                        {d.service}
                      </Link>
                    </TableCell>
                    <TableCell>{d.env}</TableCell>
                    <TableCell>
                      {d.engine}{d.managed && <span className="text-muted-foreground"> · managed</span>}
                    </TableCell>
                    <TableCell>
                      <StatusBadge view={serviceStatus(d.state)} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </PageSection>
      <PageSection title="Volumes">
        {res.volumes.length === 0 ? (
          <p className="text-sm text-muted-foreground">This project has no named volume.</p>
        ) : (
          <ul className="divide-y border-y">
            {res.volumes.map((v) => (
              <li key={v} className="py-2.5 font-mono text-xs">
                {v}
              </li>
            ))}
          </ul>
        )}
      </PageSection>
      <PageSection title="Declared secrets">
        {declared.length === 0 ? (
          <p className="text-sm text-muted-foreground">The project&apos;s file declares no secret.</p>
        ) : (
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Has a value in</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {declared.map((s) => (
                  <TableRow key={s.name}>
                    <TableCell className="font-mono text-xs">{s.name}</TableCell>
                    <TableCell>
                      {s.scopes.length === 0 ? (
                        <span className="text-warning-text">Not set</span>
                      ) : (
                        <span className="font-mono text-xs break-all">{s.scopes.join(", ")}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
        <p className="text-xs text-muted-foreground">Values are write-only. Set them on a service&apos;s page, where the ones that need a redeploy are marked.</p>
      </PageSection>
    </div>
  );
}
