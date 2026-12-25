import type { Metadata } from "next";
import { Suspense } from "react";
import { ReleaseStatus } from "@/components/settings/ReleaseSummary";
import { SettingsIndex } from "@/components/settings/SettingsIndex";
import { Skeleton } from "@/components/ui/feedback";
import { MetaItem, PageBody, PageHeader } from "@/components/ui/page";
import { agentFor } from "@/lib/agent";
import { bundledAgentVersion, dashboardVersion } from "@/lib/agent-binaries";
import { releaseNotesUrl } from "@/lib/agent-binaries-core";
import { listApiTokensWithStatus } from "@/lib/api-tokens";
import { listAccounts } from "@/lib/accounts";
import { listPasskeys, secondFactorEnrolled, totpEnabled } from "@/lib/auth/store";
import { loadCapabilities } from "@/lib/capabilities";
import { capabilityCounts, familyGroups } from "@/lib/capabilities-view-core";
import { lastBackupAt } from "@/lib/dashboard-backup";
import { load } from "@/lib/data";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { cloudflareSummary, githubAppSummary, githubConnection } from "@/lib/integrations";
import { dashboardBackupItem } from "@/lib/readiness-core";
import { getCredentials, listServers } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { notificationState, settingsCards, type NotificationState } from "@/lib/settings-core";
import { listStatusPages } from "@/lib/status-pages";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

async function notificationsOf(id: string): Promise<NotificationState> {
  const creds = getCredentials(id);
  if (!creds) return { kind: "unknown", reason: "this server is no longer registered" };
  return notificationState(await load(agentFor(creds).get("GET /v2/server/config", {})));
}

export default async function SettingsPage() {
  const { id } = await requireSession();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const [capabilities, snapshots] = await Promise.all([loadCapabilities(), fleetSnapshots()]);
  const app = githubAppSummary();
  const cloudflare = cloudflareSummary();
  const cards = settingsCards({
    totp: totpEnabled(id),
    passkeys: listPasskeys(id).length,
    accounts: listAccounts()
      .filter((a) => a.disabledAt === null)
      .map((a) => ({ admin: a.role === "admin", secondFactor: secondFactorEnrolled(a.id) || (a.sso && !a.hasPassword) })),
    tokens: listApiTokensWithStatus().map((t) => t.status),
    githubApp: app ? { label: app.name ?? app.slug ?? app.appId } : null,
    githubAccount: githubConnection()?.account ?? null,
    cloudflare: cloudflare ? { expiresOn: cloudflare.expiresOn } : null,
    backup: dashboardBackupItem(lastBackupAt(), now),
    statusPages: listStatusPages().length,
    retentions: snapshots.flatMap((s) => (s.system ? [s.system.storage.retention] : [])),
    capabilities: capabilities ? capabilityCounts(familyGroups(capabilities)) : null,
    now,
  });
  const version = dashboardVersion();
  const notifications = await Promise.all(listServers().map(async (s) => ({ id: s.id, name: s.name, state: await notificationsOf(s.id) })));
  const attention = cards.filter((c) => c.status.tone === "warning" || c.status.tone === "danger").length;

  return (
    <>
      <PageHeader
        title="Settings"
        description="This dashboard's own settings: who can sign in, what can call its API, and the outside services it talks to."
        meta={
          <>
            <MetaItem>
              Keelson <span className="font-mono">{version}</span>
            </MetaItem>
            <MetaItem>{attention === 0 ? "Nothing needs a look" : attention === 1 ? "1 section needs a look" : `${attention} sections need a look`}</MetaItem>
          </>
        }
      />
      <PageBody>
        <SettingsIndex
          cards={cards}
          notifications={notifications}
          about={{ version, agent: bundledAgentVersion(), releaseNotes: releaseNotesUrl(version) }}
          release={
            <Suspense fallback={<Skeleton className="h-20 w-full rounded-xl" />}>
              <ReleaseStatus />
            </Suspense>
          }
        />
      </PageBody>
    </>
  );
}
