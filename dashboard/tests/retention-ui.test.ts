import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { serverRetentionView } from "@/lib/retention-core";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/retention-actions", () => ({ saveRetentionAction: async () => ({ ok: true }) }));

const { RetentionList } = await import("@/components/settings/RetentionList");

const DAY = 86_400;
const storage = { retention: { deployments: 200, logs_seconds: 30 * DAY, artifacts_seconds: 14 * DAY, stats_seconds: DAY }, database_bytes: 5 * 1024 * 1024, artifacts_bytes: 1024 * 1024, tables: [{ name: "logs", rows: 5000, bytes: 4 * 1024 * 1024 }] };
/** The opening tag of the button whose text starts with `label`. */
const buttonTag = (html: string, label: string) => new RegExp(`<button[^>]*>(?:<svg[\\s\\S]*?</svg>)?${label}`).exec(html)?.[0] ?? "";
const meta = (id: string) => ({ id, name: id, url: "", transport: "direct" as const, serves: true, canDeploy: true });

describe("the retention list", () => {
  it("shows what each server keeps, the room it takes and the form with the values in force", () => {
    const html = renderToStaticMarkup(createElement(RetentionList, { views: [serverRetentionView({ server: meta("alpha"), reach: "up", system: { storage } as never }, "h1")] }));
    expect(html).toContain('data-server="alpha"');
    expect(html).toContain('href="/servers/alpha"');
    expect(html).toContain("200 deployments per service and environment");
    expect(html).toContain("30 days");
    expect(html).toContain("6.0 MiB");
    expect(html).toContain('value="200"');
    expect(html).toContain('value="30"');
    expect(buttonTag(html, "Save retention")).not.toContain('disabled=""');
    expect(html).not.toContain("could not be read");
  });

  it("says the form cannot save when the file could not be read, and why a server that does not answer shows nothing", () => {
    const html = renderToStaticMarkup(
      createElement(RetentionList, { views: [serverRetentionView({ server: meta("alpha"), reach: "up", system: { storage } as never }, null), serverRetentionView({ server: meta("beta"), reach: "down", error: "connect ECONNREFUSED" }, null)] }),
    );
    expect(html).toContain("could not be read just now");
    expect(buttonTag(html, "Save retention")).toContain('disabled=""');
    expect(html).toContain("connect ECONNREFUSED");
    expect(html.match(/data-server=/g)).toHaveLength(2);
  });

  it("explains the case of no server", () => {
    const html = renderToStaticMarkup(createElement(RetentionList, { views: [] }));
    expect(html).toContain('data-testid="retention-empty"');
    expect(html).toContain('href="/servers/new"');
  });
});
