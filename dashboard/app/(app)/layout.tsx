import { headers } from "next/headers";
import type { ReactNode } from "react";
import { PaletteProvider } from "@/components/shell/palette";
import { ScopeProvider } from "@/components/shell/scope";
import { Sidebar } from "@/components/shell/sidebar";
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
        <Sidebar
          servers={servers}
          version={dashboardVersion()}
          update={release.status === "newer" && release.latest ? { tag: release.latest.tag } : null}
          authenticator={totpEnabled()}
          stepUp={stepUpEnabled()}
        />
        <div className="lg:pl-[272px]">
          <main id="main" className="mx-auto w-full max-w-[1280px] px-4 pt-6 pb-28 md:px-8 lg:pt-9 lg:pb-16">
            {children}
          </main>
        </div>
      </PaletteProvider>
    </ScopeProvider>
  );
}
