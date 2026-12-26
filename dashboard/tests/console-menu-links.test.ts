import { describe, expect, it } from "vitest";
import { projectLinks, serverLinks, unitLinks, type MenuLinks } from "@/components/console/menu-links";
import type { Reach } from "@/lib/access-core";
import { consoleUnits } from "@/lib/console-core";
import { serverRows } from "@/lib/servers-view-core";
import { meta, project, service, snapshot } from "./fixtures";

const admin: Reach = { role: "admin", limited: false };
const reader: Reach = { role: "read", limited: false };
const snap = snapshot({
  server: meta({ id: "s1", name: "alpha" }),
  projects: [project({ services: [service({ env: "staging", hosts: ["staging.shop.dev"] }), service({ service: "nightly", kind: "job", hosts: [] }), service({ service: "worker", hosts: [] })] })],
});
const units = consoleUnits([snap], [], true);
const unit = (name: string) => units.find((u) => u.ref.service === name) as (typeof units)[number];
const labels = (links: MenuLinks["pages"]) => links.map((l) => l.label);
const hrefs = (l: MenuLinks) => [...l.settings, ...l.pages].map((x) => x.href);

describe("the menu of a service", () => {
  it("leads to its settings in its own environment, on its own server", () => {
    const { settings } = unitLinks(unit("web"), admin);
    expect(settings.map((l) => [l.label, l.href])).toEqual([
      ["Variables and secrets", "/projects/shop/services/web/configuration?env=staging&server=s1"],
      ["Domains and routes", "/projects/shop/routes?server=s1"],
      ["Project file", "/projects/shop/config?server=s1"],
    ]);
  });

  it("offers a job its runs and its schedule, and neither routes nor logs of a container", () => {
    const { settings, pages } = unitLinks(unit("nightly"), admin);
    expect(labels(settings)).toEqual(["Variables and secrets", "Schedule", "Project file"]);
    expect(labels(pages)).toEqual(["Runs", "Activity", "Project shop", "Server alpha"]);
  });

  it("copies what it has: no address for a service that answers on none", () => {
    expect(unitLinks(unit("web"), admin).copy).toContainEqual({ label: "Address", value: "https://staging.shop.dev" });
    expect(unitLinks(unit("worker"), admin).copy.map((c) => c.label)).not.toContain("Address");
  });
});

describe("the menu of a server and of a project", () => {
  const [row] = serverRows([snap], [], null);

  it("offers no page the account may not open", () => {
    expect(hrefs(serverLinks(row, admin))).toEqual(expect.arrayContaining(["/servers/s1/config", "/servers/s1/settings", "/projects/new?server=s1"]));
    expect(hrefs(serverLinks(row, reader)).filter((h) => /config|settings|new/.test(h))).toEqual([]);
    expect(labels(projectLinks("shop", reader).pages)).toContain("Environments");
  });

  it("offers a machine that only builds neither a project nor the pages it lacks, and no address when it connects by itself", () => {
    const machine = serverLinks({ ...row, machine: true, relay: true }, admin);
    expect(labels(machine.settings)).toEqual(["Server settings"]);
    expect(labels(machine.pages)).toEqual(["Overview", "System"]);
    expect(machine.copy.map((c) => c.label)).toEqual(["Name"]);
  });
});
