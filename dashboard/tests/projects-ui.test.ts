import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {} }), useSearchParams: () => new URLSearchParams() }));

const { ProjectList } = await import("@/components/projects/ProjectList");
const { ServicesTab } = await import("@/components/projects/ServicesTab");
const { ServiceFacts } = await import("@/components/projects/ServiceFacts");
const serviceNav = await import("@/components/projects/ServiceNav");
const { EnvironmentMatrix } = await import("@/components/environment/EnvironmentMatrix");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { environmentMatrix } = await import("@/lib/environment-matrix-core");
const { groupProjects } = await import("@/lib/projects-core");
const { projectRows } = await import("@/lib/project-view-core");
const { NOW, environment, project, service, snapshot } = await import("./fixtures");

const html = (node: React.ReactNode): string => renderToStaticMarkup(createElement(TooltipProvider, null, node));

const fleet = groupProjects([
  snapshot({
    projects: [project({ environments: [environment(), environment({ name: "staging" })], services: [service({ version: "v2" }), service({ env: "staging", version: "v3" })] })],
  }),
]);

describe("the project list", () => {
  it("links a one-service project to its service and shows its environments", () => {
    const out = html(createElement(ProjectList, { rows: projectRows(fleet, NOW) }));
    expect(out).toContain('data-project="shop"');
    expect(out).toContain("/projects/shop/services/web?env=production");
    expect(out).toContain("production");
    expect(out).toContain("staging");
  });
});

describe("the services tab", () => {
  it("shows one row per service with the version of each environment", () => {
    const out = html(createElement(ServicesTab, { placement: fleet[0].placements[0] }));
    expect(out).toContain("web");
    expect(out).toContain("v3");
  });
  it("says in place why a service is down, in the cell of the environment that has it", () => {
    const down = groupProjects([snapshot({ projects: [project({ environments: [environment()], services: [service({ version: "v2", state: "down", state_reason: "Exited with code 1" })] })] })]);
    const out = html(createElement(ServicesTab, { placement: down[0].placements[0] }));
    expect(out).toContain("Down");
    expect(out).toContain("Exited with code 1");
  });
  it("says so when the project declares no service", () => {
    const empty = groupProjects([snapshot({ projects: [project({ services: [], environments: [environment({ services: [] })] })] })]);
    expect(html(createElement(ServicesTab, { placement: empty[0].placements[0] }))).toContain("No services yet");
  });
});

describe("the environments matrix", () => {
  it("says in words that staging differs from production", () => {
    const out = html(createElement(EnvironmentMatrix, { matrix: environmentMatrix(fleet), canDeploy: { s1: true } }));
    expect(out).toContain("differs from production");
    expect(out).toContain("Promote");
  });
});

describe("the service page chrome", () => {
  const { ServiceNav, serviceTabHref } = serviceNav;
  const ref = { project: "shop", service: "web", env: "staging" };

  it("puts each tab on its own route and keeps the environment and the server in the query", () => {
    expect(serviceTabHref(ref, "overview")).toBe("/projects/shop/services/web?env=staging");
    expect(serviceTabHref(ref, "configuration", "s2")).toBe("/projects/shop/services/web/configuration?env=staging&server=s2");
  });

  it("marks the open tab and links the other environment, the current one being text", () => {
    const out = html(
      createElement(ServiceNav, {
        active: "configuration",
        tabs: { overview: serviceTabHref(ref, "overview"), configuration: serviceTabHref(ref, "configuration") },
        environments: [
          { key: "p", label: "production", href: serviceTabHref({ ...ref, env: "production" }, "configuration"), current: false },
          { key: "s", label: "staging", href: serviceTabHref(ref, "configuration"), current: true },
        ],
      }),
    );
    expect(out).toMatch(/<a[^>]*aria-current="page"[^>]*>Configuration<\/a>/);
    expect(out).toMatch(/<a[^>]*href="\/projects\/shop\/services\/web\/configuration\?env=production"[^>]*>production<\/a>/);
    expect(out).toMatch(/<span[^>]*aria-current="page"[^>]*>staging<\/span>/);
  });
});

describe("the serving facts", () => {
  it("shows only the facts that carry information", () => {
    const out = html(createElement(ServiceFacts, { service: service({ version: "v2", previous_version: undefined, hosts: [] }), probe: undefined }));
    expect(out).toContain("Version");
    for (const absent of ["Previous", "Hosts", "Health", "State"]) expect(out).not.toContain(absent);
  });
  it("lists the previous version and the hosts as links when there are some", () => {
    const out = html(createElement(ServiceFacts, { service: service({ version: "v2", previous_version: "v1", hosts: ["shop.example.com"] }), probe: undefined }));
    expect(out).toContain("Previous");
    expect(out).toContain('href="https://shop.example.com"');
  });
});
