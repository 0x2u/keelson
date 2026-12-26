import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { AdvancedSetup } from "@/components/connections/AdvancedSetup";
import { CloudflareCard, type CloudflareZones } from "@/components/connections/CloudflareCard";
import { GithubAppCard } from "@/components/connections/GithubAppCard";
import { GithubConnectionCard } from "@/components/connections/GithubConnectionCard";
import { GithubIntegrationCard, type InstallationsView } from "@/components/connections/GithubIntegrationCard";
import { GithubWebhookCard } from "@/components/connections/GithubWebhookCard";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { MetaItem, PageBody, PageHeader, Section } from "@/components/ui/page";
import { listZones } from "@/lib/cloudflare";
import { CloudflareError } from "@/lib/cloudflare-core";
import { publicUrl, secureCookies, trustProxy } from "@/lib/env";
import { GithubAppError, appHookUrl, installationOverview, invalidateInstalledRepos } from "@/lib/github-app";
import { connectBase } from "@/lib/github-connect";
import { FAILURES, isFailureCode, staleHook, type StaleHook } from "@/lib/github-connect-core";
import { webhookUrl } from "@/lib/github-webhook-core";
import { cloudflareSummary, cloudflareToken, githubAppSummary, githubConnection, webhookSecretSince } from "@/lib/integrations";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Integrations" };
export const dynamic = "force-dynamic";

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  const query = await searchParams;
  const one = (name: string) => (typeof query[name] === "string" ? query[name] : undefined);
  const returned = one("github") === "installed";
  const failure = one("github_error");
  // Coming back from the installation: GitHub knows something the listing kept for a minute does not.
  if (returned) invalidateInstalledRepos();

  const h = await headers();
  const url = webhookUrl({
    publicUrl: publicUrl(),
    host: h.get("host"),
    forwardedHost: h.get("x-forwarded-host"),
    forwardedProto: h.get("x-forwarded-proto"),
    trustProxy: trustProxy(),
    secure: secureCookies(),
  });

  const app = githubAppSummary();
  let installations: InstallationsView | null = null;
  let error: string | null = null;
  let hook: StaleHook | null = null;
  const base = connectBase();
  if (app) {
    // A webhook that cannot be read is not reported on its own: the installations are read with the same credentials.
    const held = base.ok ? appHookUrl().catch(() => null) : null;
    try {
      const overview = await installationOverview();
      installations = { installations: overview.installations, accounts: overview.accounts, repos: overview.repos.map((r) => ({ fullName: r.fullName, private: r.private })), truncated: overview.truncated, warnings: overview.warnings };
    } catch (err) {
      error = err instanceof GithubAppError ? err.message : "Could not ask GitHub about the installations.";
    }
    if (base.ok) hook = staleHook(await held, base.origin);
  }
  const cloudflare = cloudflareSummary();
  let zones: CloudflareZones | null = null;
  let zonesError: string | null = null;
  const cloudflareSecret = cloudflare ? cloudflareToken() : null;
  if (cloudflareSecret !== null) {
    try {
      const listed = await listZones(cloudflareSecret);
      zones = { names: listed.zones.map((z) => z.name), truncated: listed.truncated };
    } catch (err) {
      zonesError = err instanceof CloudflareError ? err.message : "Could not ask Cloudflare for the zones.";
    }
  }
  const secretSince = webhookSecretSince();
  const token = githubConnection();
  const githubReady = app !== null && installations !== null && installations.installations > 0;

  return (
    <>
      <PageHeader
        title="Integrations"
        description="The GitHub and Cloudflare credentials this dashboard uses itself: they are connections of the dashboard's scope, listed with the others in Connections, and never sent to a server. Stored encrypted and only used from this server."
        meta={
          <>
            <MetaItem>GitHub {githubReady ? "connected" : app ? "not installed yet" : "not connected"}</MetaItem>
            <MetaItem>Cloudflare {cloudflare ? "connected" : "not connected"}</MetaItem>
            <MetaItem>
              <Link href="/settings/connections" className="hover:text-fg hover:underline">
                All connections
              </Link>
            </MetaItem>
          </>
        }
        actions={
          app !== null && (
            <Button asChild variant="primary">
              <Link href="/projects/new">
                <PlusIcon aria-hidden />
                New project
              </Link>
            </Button>
          )
        }
      />
      <PageBody>
        {(failure !== undefined || (returned && githubReady)) && (
          <div className="grid gap-3">
            {failure !== undefined && (
              <Callout tone="danger" title="GitHub was not connected">
                {isFailureCode(failure) ? FAILURES[failure] : "The connection did not finish. Start again with Connect GitHub."}
              </Callout>
            )}
            {returned && githubReady && (
              <Callout tone="success" title="The App is installed">
                The repositories it can reach are listed below.
              </Callout>
            )}
          </div>
        )}
        <Section title="Source code" description="Where projects are built and deployed from.">
          <GithubIntegrationCard
            app={app ? { appId: app.appId, slug: app.slug, name: app.name, owner: app.owner } : null}
            installations={installations}
            error={error}
            staleHook={hook}
            publicUrlProblem={base.ok ? null : base.error}
            replacing={app !== null}
          />
        </Section>
        <Section title="DNS" description="Where the hosts of routes get their records.">
          <CloudflareCard connection={cloudflare} zones={zones} error={zonesError} />
        </Section>
        <AdvancedSetup>
          <GithubAppCard app={app} webhookSecretSet={secretSince !== null} />
          <GithubConnectionCard account={token?.account || token?.ref || null} />
          <GithubWebhookCard url={url} since={secretSince} />
        </AdvancedSetup>
      </PageBody>
    </>
  );
}
