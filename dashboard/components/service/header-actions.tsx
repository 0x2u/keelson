import type { DeploymentSummary } from "@/contract/types";
import { ServiceActions } from "@/components/service/ServiceActions";
import type { ServiceContext } from "@/components/service/service-page";
import { actionIntent } from "@/lib/action-intent-core";
import { recentVersions, serviceActions } from "@/lib/service-view-core";

/**
 * The header's actions, the same on every tab of a service: what can be done now (or why not), the versions that ran before,
 * the other environments a promotion can go to, and the dialog a link (`?deploy=1`...) asked to open.
 */
export function HeaderActions({ ctx, deployments }: { ctx: ServiceContext; deployments: readonly DeploymentSummary[] }) {
  const { query, serverId, view, ref, canDeploy, having } = ctx;
  const targets = having.filter((e) => e.server.id === serverId && e.env.name !== view.env).map((e) => ({ env: e.env.name, version: e.services.find((s) => s.service === ref.service)?.version }));
  const intent = actionIntent(query);
  return (
    <ServiceActions
      key={`${intent.deploy}-${intent.rollback}-${intent.promote}`}
      serverId={serverId}
      service={view}
      actions={serviceActions(view, { canDeploy, otherEnvironments: targets.map((t) => t.env) })}
      recent={recentVersions(deployments)}
      builds={view.plan?.build !== undefined}
      targets={targets}
      intent={intent}
    />
  );
}
