import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/settings/security" }));

const { SettingsNav } = await import("@/components/settings/SettingsNav");

describe("the settings navigation", () => {
  it("is a nav landmark linking every page and marking the current one", () => {
    const html = renderToStaticMarkup(createElement(SettingsNav));
    expect(html).toContain("<nav");
    for (const href of ["/settings", "/settings/security", "/settings/api-tokens", "/settings/connections", "/settings/integrations", "/settings/notifications", "/settings/retention", "/settings/capabilities", "/settings/backup"]) expect(html).toContain(`href="${href}"`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/settings\/security"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/settings\/security"/);
  });

  it("marks the index on /settings and a section on its sub-pages", () => {
    expect(renderToStaticMarkup(createElement(SettingsNav, { pathname: "/settings" }))).toMatch(/href="\/settings"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/settings"/);
    expect(renderToStaticMarkup(createElement(SettingsNav, { pathname: "/settings/connections/telegram" }))).toMatch(/href="\/settings\/connections"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/settings\/connections"/);
  });
});
