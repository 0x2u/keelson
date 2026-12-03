import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Capabilities, Capability } from "@/contract/types";
import { FAMILIES, capabilityCounts, connectionTypeRows, eventRows, familyGroups } from "@/lib/capabilities-view-core";

const { CapabilitiesList } = await import("@/components/settings/CapabilitiesList");

const caps: Capabilities = {
  capabilities: [
    { family: "trigger", name: "push", state: "I", summary: "A push to a branch." },
    { family: "kind", name: "container", state: "I", summary: "A container." },
    { family: "kind", name: "function", state: "R", summary: "Serverless functions." },
    { family: "publish_target", name: "s3", state: "R", summary: "An S3 bucket." },
    { family: "dreams" as Capability["family"], name: "lucid", state: "R", summary: "A family from a newer agent." },
  ],
  connection_types: [
    { name: "telegram", summary: "A Telegram bot.", scope: "agent", fields: [], slots: ["notifications"], probe: true },
    { name: "github", summary: "GitHub.", scope: "dashboard", fields: [], slots: ["source"], probe: false },
  ],
  events: ["service.down", "something.new"],
};

describe("the families of the registry", () => {
  const groups = familyGroups(caps);

  it("lists every family in the registry's order, the empty ones too, then the ones this dashboard does not know", () => {
    expect(groups.map((g) => g.family)).toEqual([...FAMILIES.map((f) => f.family), "dreams"]);
    expect(groups.find((g) => g.family === "probe")).toMatchObject({ entries: [], active: 0, planned: 0 });
  });

  it("keeps the agent's order inside a family and says Active or Planned for each entry", () => {
    expect(groups.find((g) => g.family === "kind")?.entries).toEqual([
      { name: "container", summary: "A container.", state: "I", label: "Active", active: true },
      { name: "function", summary: "Serverless functions.", state: "R", label: "Planned", active: false },
    ]);
  });

  it("counts what is active and what is planned, per family and in all", () => {
    expect(groups.find((g) => g.family === "kind")).toMatchObject({ active: 1, planned: 1 });
    expect(capabilityCounts(groups)).toEqual({ active: 2, planned: 3 });
  });

  it("describes the connection types and the events, with the forms' sentence for a known event", () => {
    expect(connectionTypeRows(caps)).toEqual([
      { name: "telegram", summary: "A Telegram bot.", scope: "agent", scopeLabel: "Sent to the servers", slots: ["notifications"] },
      { name: "github", summary: "GitHub.", scope: "dashboard", scopeLabel: "Used by the dashboard only", slots: ["source"] },
    ]);
    expect(eventRows(caps)).toEqual([
      { value: "service.down", label: "A service went down" },
      { value: "something.new", label: "something.new" },
    ]);
  });
});

describe("the capabilities list", () => {
  const html = renderToStaticMarkup(createElement(CapabilitiesList, { caps }));

  it("has a section for every family, the empty ones included", () => {
    for (const f of FAMILIES) expect(html).toContain(`data-family="${f.family}"`);
    expect(html).toContain('data-family="dreams"');
    expect(html).toContain("This server registers nothing in this family.");
  });

  it("shows a planned entry as Planned in words, never hiding it", () => {
    const planned = /<li[^>]*data-capability="function"[^>]*>[\s\S]*?<\/li>/.exec(html)?.[0] ?? "";
    expect(planned).toContain('data-state="planned"');
    expect(planned).toContain("Serverless functions.");
    expect(planned).toContain("Planned");
    expect(planned).not.toContain("Active");
    const active = /<li[^>]*data-capability="container"[^>]*>[\s\S]*?<\/li>/.exec(html)?.[0] ?? "";
    expect(active).toContain('data-state="active"');
    expect(active).toContain("Active");
  });

  it("explains what reserved means, with the counts", () => {
    expect(html).toContain("2 active, 3 planned");
    expect(html).toContain("the loader refuses it");
  });

  it("lists the connection types and the notification events", () => {
    expect(html).toContain('data-connection-type="telegram"');
    expect(html).toContain("Used by the dashboard only");
    expect(html).toContain("A service went down");
    expect(html).toContain("something.new");
  });
});
