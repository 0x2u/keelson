import { TableCard } from "@/components/layout";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { RouteView } from "@/contract/types";
import { routeKind, routeTarget } from "@/lib/project-view-core";
import type { Placement } from "@/lib/projects-core";

const restrictions = (r: RouteView): string[] => [
  ...(r.allow.length > 0 ? [`only ${r.allow.join(", ")}`] : []),
  ...(r.certificate ? [`certificate ${r.certificate}`] : []),
  ...(Object.keys(r.headers).length > 0 ? [`${Object.keys(r.headers).length} header${Object.keys(r.headers).length === 1 ? "" : "s"}`] : []),
];

/** The hosts the proxy answers to for this project and where each sends traffic. The file is the source: edit it in Configuration. */
export function RoutesTab({ placement }: { placement: Placement }) {
  const routes = placement.project.routes;
  if (routes.length === 0) {
    return <p className="text-sm text-muted-foreground">No routes: nothing of this project is exposed through the proxy yet. Declare one in the Configuration tab.</p>;
  }
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Hosts</TableHead>
            <TableHead>Environment</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead>Goes to</TableHead>
            <TableHead>Restrictions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {routes.map((r, i) => (
            <TableRow key={`${r.env}-${r.hosts.join(",")}-${i}`}>
              <TableCell className="font-mono text-xs">{r.hosts.join(", ")}</TableCell>
              <TableCell>{r.env}</TableCell>
              <TableCell>{routeKind(r)}</TableCell>
              <TableCell className="font-mono text-xs">{routeTarget(r)}</TableCell>
              <TableCell>
                {restrictions(r).length > 0 ? restrictions(r).join(" · ") : <span className="text-muted-foreground">None</span>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
