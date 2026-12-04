import { headers } from "next/headers";
import type { ReactNode } from "react";
import { Header } from "@/components/shell/header";
import { PaletteProvider } from "@/components/shell/palette";
import { ScopeProvider } from "@/components/shell/scope";
import { dashboardVersion } from "@/lib/agent-binaries";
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
  await requireSession({ allowSetupSession: pathname === "/settings/security" });
  startFleet();
  const servers = listServers().map((s) => ({ id: s.id, name: s.name }));
  const release = releaseCheckSoon();
  return (
    <ScopeProvider>
      <PaletteProvider>
        <Header
          servers={servers}
          version={dashboardVersion()}
          update={release.status === "newer" && release.latest ? { tag: release.latest.tag } : null}
          authenticator={totpEnabled()}
          stepUp={stepUpEnabled()}
        />
        <main id="main" className="mx-auto w-full max-w-[1320px] px-4 pt-8 pb-24 md:px-8">
          {children}
        </main>
      </PaletteProvider>
    </ScopeProvider>
  );
}
