import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeployFields, initialDeploy } from "@/components/projects/DeployFields";
import type { CommitChoice, CommitsState } from "@/lib/recent-commits-core";

const now = "2026-12-05T10:00:00Z";
const items: CommitChoice[] = [
  { sha: "a".repeat(40), short: "aaaaaaa", message: "Fix the cart", author: "Ada", date: now, age: "3 h ago" },
  { sha: "b".repeat(40), short: "bbbbbbb", message: "Add a page", author: "Grace", date: now, age: "1 day ago" },
];
/** `createElement` without the component prop types. */
const h = createElement as unknown as (type: unknown, props: object | null, ...children: unknown[]) => ReactElement;
const render = (mode: "tag" | "sha", value: string, commits: CommitsState) =>
  renderToStaticMarkup(h(DeployFields, { id: "d", kind: "container", label: "What to deploy", state: { mode, value }, onChange: () => {}, commits }));

describe("the deploy dialog's commits", () => {
  it("starts on the commits for a service that builds from its repository, and on its image otherwise", () => {
    expect(initialDeploy("container", true).mode).toBe("sha");
    expect(initialDeploy("container").mode).toBe("tag");
    expect(initialDeploy("static", true).mode).toBe("sha");
    expect(initialDeploy("static").mode).toBe("version");
  });

  it("lists the commits with the newest marked, and marks the one chosen", () => {
    const html = render("sha", "b".repeat(40), { status: "ready", repo: "example/shop", branch: "main", items });
    expect(html).toContain("Latest commits on main");
    expect(html).toContain("Fix the cart");
    expect(html).toContain("Add a page");
    expect(html).toContain("Ada · 3 h ago");
    expect(html.match(/>Latest</g)).toHaveLength(1);
    expect(html).toContain('placeholder="or paste another commit"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("says it is reading, or why there is no list, and keeps the input to paste into", () => {
    expect(render("sha", "", { status: "loading" })).toContain("Reading the latest commits");
    const html = render("sha", "", { status: "unavailable", reason: "Keelson cannot read this repository's commits." });
    expect(html).toContain("Keelson cannot read this repository");
    expect(html).toContain('placeholder="a1b2c3d"');
  });

  it("offers no commits when what to deploy is a tag", () => {
    expect(render("tag", "", { status: "ready", repo: "example/shop", branch: "main", items })).not.toContain("Fix the cart");
  });

  it("explains a tag and a digest in plain words", () => {
    expect(render("tag", "", { status: "idle" })).toContain("can be moved to another image later");
  });
});
