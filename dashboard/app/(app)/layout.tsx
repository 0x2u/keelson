import { headers } from "next/headers";
import type { ReactNode } from "react";
import { AccessProvider } from "@/components/kit/access";
import { PaletteProvider } from "@/components/shell/palette";
import { ScopeProvider } from "@/components/shell/scope";
import { Sidebar } from "@/components/shell/sidebar";
import { dashboardVersion } from "@/lib/agent-binaries";
import { ANY_PROJECT } from "@/lib/accounts-core";
import { totpEnabled } from "@/lib/auth/store";
import { stepUpEnabled } from "@/lib/env";
import { startFleet } from "@/lib/fleet-cache";
import { releaseCheckSoon } from "@/lib/release-check";
import { listServers } from "@/lib/servers";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // With KEELSON_REQUIRE_2FA a password-only session may reach exactly one page: where the second factor is set up.
  const pathname = (await headers()).get("x-pathname");
  const account = await requireSession({ role: "read", project: ANY_PROJECT, allowSetupSession: pathname === "/settings/security" });
  startFleet();
  const limited = account.projects !== null;
  const servers = limited ? [] : listServers().map((s) => ({ id: s.id, name: s.name }));
  const release = releaseCheckSoon();
  return (
    <AccessProvider value={{ role: account.role, limited, name: account.name, login: account.login }}>
      <ScopeProvider>
        <PaletteProvider>
          <Sidebar
            servers={servers}
            version={dashboardVersion()}
            update={account.role === "admin" && release.status === "newer" && release.latest ? { tag: release.latest.tag } : null}
            authenticator={totpEnabled(account.id)}
            stepUp={stepUpEnabled()}
          />
          <div className="lg:pl-66">
            <main id="main" className="mx-auto w-full max-w-[1240px] px-4 pt-5 pb-24 md:px-8 lg:pt-7 lg:pb-16">
              {children}
            </main>
          </div>
        </PaletteProvider>
      </ScopeProvider>
    </AccessProvider>
  );
}
