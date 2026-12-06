import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { latestDeploy, latestNote, serviceActions } from "@/lib/service-view-core";
import { service } from "./fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => "/projects/shop", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/deployment-actions", () => ({ deployAction: async () => ({ ok: false }), deployLatestAction: async () => ({ ok: false }), rollbackAction: async () => ({ ok: false }) }));
vi.mock("@/app/service-actions", () => ({ serviceAction: async () => ({ ok: false }) }));
vi.mock("@/app/environment-actions", () => ({}));
vi.mock("@/app/preview-actions", () => ({}));

const { TooltipProvider } = await import("@/components/ui/overlay");
const { ServiceActions } = await import("@/components/service/ServiceActions");

const h = createElement as unknown as (type: unknown, props: object | null) => ReactElement;
const html = (props: object) => renderToStaticMarkup(createElement(TooltipProvider, null, h(ServiceActions, props)));

const built = service({ plan: { line: 1, steps: [], before_build: [], before_activate: [], after_activate: [], publish: [], build: { preset: "nextjs" } as never } });
const source = { repo: "acme/shop", branch: "main", hosts: [] };

describe("Deploy latest", () => {
  it("is offered for a service built from the project's GitHub repository that no push deploys", () => {
    expect(latestDeploy(built, source, true)).toEqual({ label: "Deploy latest of main", branch: "main" });
    expect(latestDeploy(built, { repo: "acme/shop", hosts: [] }, true)).toEqual({ label: "Deploy latest" });
    expect(latestDeploy(service({ kind: "static" }), source, true)).toMatchObject({ label: "Deploy latest of main" });
  });

  it("is not offered when a push deploys, nothing is built from source, the code is not on GitHub, or the caller cannot deploy", () => {
    expect(latestDeploy({ ...built, triggers: { ...built.triggers, push: true } }, source, true)).toBeNull();
    expect(latestDeploy(service(), source, true)).toBeNull();
    expect(latestDeploy(service({ kind: "database" }), source, true)).toBeNull();
    expect(latestDeploy(built, { dir: "/srv/shop", hosts: [] }, true)).toBeNull();
    expect(latestDeploy(built, { provider: "gitlab", repo: "acme/shop", hosts: [] }, true)).toBeNull();
    expect(latestDeploy(built, undefined, true)).toBeNull();
    expect(latestDeploy(built, source, false)).toBeNull();
    expect(latestDeploy({ ...built, enabled: false }, source, true)).toBeNull();
  });

  it("says in one sentence why a push does not deploy, and what changes that", () => {
    expect(latestNote(false)).toBe("A push does not deploy this service: connect GitHub in Settings > Integrations to make every push deploy.");
    expect(latestNote(true)).toContain("give it a push trigger");
  });

  it("is a button beside Deploy, with the branch in its label, only when it is offered", () => {
    const props = { serverId: "s1", service: built, actions: serviceActions(built, { canDeploy: true, otherEnvironments: [] }), recent: [], targets: [], intent: {} };
    const markup = html({ ...props, latest: { label: "Deploy latest of main", branch: "main", note: latestNote(false) } });
    expect(markup).toContain('data-action="deploy-latest"');
    expect(markup).toContain("Deploy latest of main");
    expect(markup.indexOf('data-action="deploy-latest"')).toBeLessThan(markup.indexOf('data-action="deploy"'));
    expect(html(props)).not.toContain("deploy-latest");
    expect(html({ ...props, latest: null })).not.toContain("deploy-latest");
  });
});
