import type { Metadata } from "next";
import { AccountsSection, type AccountView } from "@/components/accounts/AccountsSection";
import { SsoSection } from "@/components/accounts/SsoSection";
import { MetaItem, PageBody, PageHeader } from "@/components/ui/page";
import { listAccounts, openLinks } from "@/lib/accounts";
import { secondFactorEnrolled } from "@/lib/auth/store";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { requireSession } from "@/lib/session";
import { redirectUri, ssoConfig } from "@/lib/sso";

export const metadata: Metadata = { title: "Accounts" };
export const dynamic = "force-dynamic";

export default async function AccountsPage() {
  const me = await requireSession();
  const links = openLinks();
  const sso = ssoConfig();
  const accounts = listAccounts().map((a): AccountView => ({ ...a, secondFactor: secondFactorEnrolled(a.id), linkUntil: links.get(a.id) ?? null }));
  // The names an account is already held to stay in the list even when no server has the project now.
  const projects = [...new Set([...(await fleetSnapshots()).flatMap((s) => s.projects.map((p) => p.name)), ...accounts.flatMap((a) => a.projects ?? [])])].sort();
  return (
    <>
      <PageHeader
        title="Accounts"
        description="Who signs in to this dashboard, and how far each one goes."
        meta={<MetaItem>{accounts.length === 1 ? "1 account" : `${accounts.length} accounts`}</MetaItem>}
      />
      <PageBody>
        <AccountsSection accounts={accounts} projects={projects} me={me.id} sso={sso && { name: sso.name, only: sso.only }} />
        <SsoSection sso={sso} redirect={redirectUri()} />
      </PageBody>
    </>
  );
}
