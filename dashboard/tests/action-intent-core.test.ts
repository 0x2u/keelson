import { describe, expect, it } from "vitest";
import { actionIntent, NO_INTENT } from "@/lib/action-intent-core";
import { ACTION_HREFS } from "@/lib/palette-core";

const web = { project: "shop", service: "web", env: "production" };

/** What a page receives from a link: its path and its parsed query. */
function landing(href: string) {
  const url = new URL(href, "http://dashboard");
  return { path: url.pathname, env: url.searchParams.get("env"), intent: actionIntent(Object.fromEntries(url.searchParams)) };
}

describe("the service pages the palette's actions open", () => {
  it("opens one dialog per link, on the service's page and environment", () => {
    expect(landing(ACTION_HREFS.deploy(web))).toEqual({ path: "/projects/shop/services/web", env: "production", intent: { ...NO_INTENT, deploy: true } });
    expect(landing(ACTION_HREFS.rollback(web)).intent).toEqual({ ...NO_INTENT, rollback: true });
    expect(landing(ACTION_HREFS.promote(web)).intent).toEqual({ ...NO_INTENT, promote: true });
    expect(landing(ACTION_HREFS.restart(web)).intent).toEqual({ ...NO_INTENT, restart: true });
    expect(landing(ACTION_HREFS.stop(web)).intent).toEqual({ ...NO_INTENT, stop: true });
  });
  it("reads the first value of a repeated parameter", () => {
    expect(actionIntent({ deploy: ["1", "0"] }).deploy).toBe(true);
  });
  it("does nothing for any other value, so a page opened by hand is quiet", () => {
    expect(actionIntent({})).toEqual(NO_INTENT);
    expect(actionIntent({ deploy: "0", rollback: "yes", promote: "true" })).toEqual(NO_INTENT);
  });
});
