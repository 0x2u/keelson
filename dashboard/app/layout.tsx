import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";
import { Backdrop } from "@/components/shell/backdrop";
import { TooltipProvider } from "@/components/ui/overlay";
import { Toaster } from "@/components/ui/toaster";
import { ACCENT_COOKIE, BACKDROP_COOKIE, parseAppearance } from "@/lib/appearance-core";
import "./globals.css";

// The content security policy carries a nonce that changes per response: no page can be prerendered.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Keelson", template: "%s · Keelson" },
  description: "Deploy and operate containerized services on your own servers.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f0f1f4" },
    { media: "(prefers-color-scheme: dark)", color: "#101114" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The theme script is inline: it only runs under the page's CSP with this response's nonce (set by proxy.ts).
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const jar = await cookies();
  const { accent, backdrop } = parseAppearance(jar.get(ACCENT_COOKIE)?.value, jar.get(BACKDROP_COOKIE)?.value);
  return (
    <html lang="en" data-accent={accent} data-backdrop={backdrop ? "on" : "off"} suppressHydrationWarning>
      <body className="min-h-dvh">
        <Backdrop />
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange nonce={nonce}>
          <TooltipProvider delayDuration={250}>
            <a href="#main" className="sr-only z-[60] rounded-lg bg-accent px-3 py-2 text-sm text-on-accent focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
              Skip to content
            </a>
            {children}
          </TooltipProvider>
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
