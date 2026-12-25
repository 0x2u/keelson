import type { Metadata } from "next";
import { headers } from "next/headers";
import { ApiTokensSection } from "@/components/security/ApiTokensSection";
import { Code } from "@/components/ui/code";
import { MetaItem, PageBody, PageHeader } from "@/components/ui/page";
import { listApiTokensWithStatus } from "@/lib/api-tokens";
import { publicUrl, secureCookies, trustProxy } from "@/lib/env";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { dashboardOrigin } from "@/lib/github-webhook-core";
import { listServers } from "@/lib/servers";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "API tokens" };
export const dynamic = "force-dynamic";

export default async function ApiTokensPage() {
  await requireSession();
  const h = await headers();
  const origin = dashboardOrigin({
    publicUrl: publicUrl(),
    host: h.get("host"),
    forwardedHost: h.get("x-forwarded-host"),
    forwardedProto: h.get("x-forwarded-proto"),
    trustProxy: trustProxy(),
    secure: secureCookies(),
  });
  const tokens = listApiTokensWithStatus();
  const projects = [...new Set((await fleetSnapshots()).flatMap((s) => s.projects.map((p) => p.name)))].sort();
  const active = tokens.filter((t) => t.status === "active").length;
  return (
    <>
      <PageHeader
        title="API tokens"
        description="Access for machines: a script, a CI job or an AI assistant through the MCP server. Each token has a scope, an expiry and can be limited to some servers and projects."
        meta={
          <>
            <MetaItem>{active === 1 ? "1 active token" : `${active} active tokens`}</MetaItem>
            <MetaItem>
              REST API under <Code>/api/v1</Code>
            </MetaItem>
          </>
        }
      />
      <PageBody>
        <ApiTokensSection tokens={tokens} servers={listServers().map((s) => ({ id: s.id, name: s.name }))} projects={projects} origin={origin} />
      </PageBody>
    </>
  );
}
