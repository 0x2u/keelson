import type { Metadata } from "next";
import { PasskeysSection } from "@/components/security/PasskeysSection";
import { RecoveryCodesSection } from "@/components/security/RecoveryCodesSection";
import { RevokeSection } from "@/components/security/RevokeSection";
import { SessionsSection } from "@/components/security/SessionsSection";
import { TotpSection } from "@/components/security/TotpSection";
import { StatusBadge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/feedback";
import { MetaItem, PageBody, PageHeader, Section, TextLink } from "@/components/ui/page";
import { listLiveSessions, listPasskeys, recoveryCodesLeft, secondFactorEnrolled, totpEnabled } from "@/lib/auth/store";
import { passkeysAvailable } from "@/lib/auth/webauthn";
import { activityHref } from "@/lib/nav-core";
import { currentSession, requireSession } from "@/lib/session";
import { securityStatus } from "@/lib/settings-core";

export const metadata: Metadata = { title: "Security" };
export const dynamic = "force-dynamic";

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ required?: string }> }) {
  await requireSession({ allowSetupSession: true });
  const query = await searchParams;
  const required = query.required === "1";
  const current = await currentSession();
  const passkeys = listPasskeys().map(({ id, name, createdAt, lastUsedAt, transports }) => ({ id, name, createdAt, lastUsedAt, transports }));
  const sessions = listLiveSessions().map(({ id, createdAt, lastSeenAt, ip, userAgent, method }) => ({ id, createdAt, lastSeenAt, ip, userAgent, method }));
  const totp = totpEnabled();
  const enrolled = secondFactorEnrolled();
  const status = securityStatus(totp, passkeys.length);

  return (
    <>
      <PageHeader
        title="Security"
        status={<StatusBadge view={{ tone: status.tone, label: enrolled ? "2FA on" : "2FA off" }} />}
        description="Protect access to this dashboard. It can deploy to and read logs from every server, so a second factor, recovery codes and a watch on active sessions matter."
        meta={
          <>
            <MetaItem>{status.label}</MetaItem>
            <MetaItem>{sessions.length === 1 ? "1 active session" : `${sessions.length} active sessions`}</MetaItem>
          </>
        }
      />
      <PageBody>
        {required && (
          <Callout tone="warning" title={enrolled ? "Sign in again to continue" : "A second factor is required"}>
            {enrolled
              ? "Your second factor is set up. Sign out and sign in again with it to unlock the rest of the dashboard."
              : "This dashboard is configured to refuse sessions without a second factor. Set up an authenticator or a passkey below, then sign in again."}
          </Callout>
        )}
        <Section id="factors" title="Second factor" description="Asked after the password at every sign-in. One is enough; both is better.">
          <div className="grid gap-4">
            <TotpSection enabled={totp} />
            <PasskeysSection available={passkeysAvailable()} passkeys={passkeys} />
            {enrolled && <RecoveryCodesSection left={recoveryCodesLeft()} />}
          </div>
        </Section>
        <Section
          id="sessions"
          title="Sessions"
          actions={
            <TextLink href={activityHref({ kind: "security" })} className="inline-flex items-center gap-1 text-[13px]">
              See the security events in Activity
            </TextLink>
          }
        >
          <SessionsSection sessions={sessions} currentId={current?.id ?? null} />
        </Section>
        {!required && (
          <Section id="leak" title="Suspected leak" description="Take back every access handed out, then give each server new credentials.">
            <RevokeSection />
          </Section>
        )}
      </PageBody>
    </>
  );
}
