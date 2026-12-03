import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as Radix from "radix-ui";
import { describe, expect, it, vi } from "vitest";
import { confirmEnabled } from "@/lib/confirm-core";
import { gateOf, isStepUpError, READ_ONLY_REASON } from "@/lib/gate-core";
import { STEP_UP_MESSAGE } from "@/lib/step-up-core";
import { toastCopy } from "@/lib/toast-core";

// Radix alert-dialog parts need a mounted portal; the body is what is under test.
vi.mock("radix-ui", async (original) => {
  const actual = await original<typeof Radix>();
  const { createElement: h } = await import("react");
  const part = (tag: string) => (p: Record<string, unknown>) => {
    const { asChild, ...rest } = p;
    return asChild ? (rest.children as ReactElement) : h(tag, rest);
  };
  return {
    ...actual,
    AlertDialog: { ...actual.AlertDialog, Root: part("div"), Portal: part("div"), Overlay: part("div"), Content: part("div"), Title: part("h2"), Description: part("div"), Cancel: part("span"), Trigger: part("span"), Action: part("span") },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));

const { Button } = await import("@/components/ui/button");
const { TooltipProvider } = await import("@/components/ui/overlay");
const { Field, SecretField, TextAreaField, TextField, describeField } = await import("@/components/ui/form");
const { ConfirmBody, GatedButton, StepUpAction, ActionError } = await import("@/components/kit/actions");
const { CantTell, UnansweredNotice } = await import("@/components/kit/unanswered");
const { ImageRef } = await import("@/components/kit/version");
const { PlayIcon } = await import("lucide-react");

/** `createElement` without the component prop types: these tests pass partial props on purpose. */
const h = createElement as unknown as (type: unknown, props: object | null, ...children: unknown[]) => ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(createElement(TooltipProvider, null, el));
/** The disabled attribute (not the `disabled:` utility classes). */
const DISABLED = /<button[^>]* disabled=""/;

describe("Button loading", () => {
  it("swaps the leading icon for the spinner, is busy and disabled", () => {
    const out = html(h(Button, { loading: true }, h(PlayIcon, null), "Start"));
    expect(out).toContain('aria-busy="true"');
    expect(out).toMatch(DISABLED);
    expect(out).toContain("animate-spin");
    expect(out).not.toContain("lucide-play");
    expect(out).toContain("Start");
  });
  it("puts the spinner in front of a label without an icon", () => {
    const out = html(h(Button, { loading: true }, "Save"));
    expect(out.indexOf("animate-spin")).toBeLessThan(out.indexOf("Save"));
  });
  it("is plain when not loading", () => {
    const out = html(h(Button, null, h(PlayIcon, null), "Start"));
    expect(out).not.toContain("aria-busy");
    expect(out).not.toContain("animate-spin");
    expect(out).toContain("lucide-play");
  });
});

describe("gate", () => {
  it("covers the matrix", () => {
    expect(gateOf({ canDeploy: false })).toEqual({ state: "read-only", reason: "Read-only server" });
    expect(gateOf({ canDeploy: false, stepUp: true }).state).toBe("read-only");
    expect(gateOf({ canDeploy: true, stepUp: true }).state).toBe("locked");
    expect(gateOf({ canDeploy: true })).toEqual({ state: "allowed", reason: null });
  });
  it("recognises the step-up refusal", () => {
    expect(isStepUpError(`The service's image decides what runs on the server. ${STEP_UP_MESSAGE}`)).toBe(true);
    expect(isStepUpError("Nope")).toBe(false);
    expect(isStepUpError(undefined)).toBe(false);
  });
  it("GatedButton: read-only is disabled behind a focusable reason, the others are enabled", () => {
    const ro = html(h(GatedButton, { canDeploy: false }, "Edit"));
    expect(ro).toContain('tabindex="0"');
    expect(ro).toMatch(DISABLED);
    expect(ro).toContain('data-gate="read-only"');
    expect(READ_ONLY_REASON).toBe("Read-only server");
    const ok = html(h(GatedButton, { canDeploy: true }, "Edit"));
    expect(ok).not.toMatch(DISABLED);
    expect(ok).toContain('data-gate="allowed"');
    const locked = html(h(GatedButton, { canDeploy: true, stepUp: true }, "Edit"));
    expect(locked).not.toMatch(DISABLED);
    expect(locked).toContain('data-gate="locked"');
  });
  it("offers Unlock beside a step-up error only", () => {
    expect(html(h(StepUpAction, { error: STEP_UP_MESSAGE }))).toContain("Unlock");
    expect(html(h(StepUpAction, { error: "Other" }))).toBe("");
    expect(html(h(ActionError, { error: STEP_UP_MESSAGE }))).toContain("Unlock");
    expect(html(h(ActionError, { error: null }))).toBe("");
  });
});

describe("ConfirmDialog", () => {
  it("typed name enables the confirm button only on an exact match", () => {
    expect(confirmEnabled({ typed: "", required: "web" })).toBe(false);
    expect(confirmEnabled({ typed: "we", required: "web" })).toBe(false);
    expect(confirmEnabled({ typed: "web", required: "web" })).toBe(true);
    expect(confirmEnabled({ typed: "", required: undefined })).toBe(true);
    expect(confirmEnabled({ typed: "web", required: "web", pending: true })).toBe(false);
  });
  const base = { title: "Remove web?", description: "Gone.", confirmLabel: "Remove", onConfirm: () => {}, pending: false };
  it("renders a typed-name field, a disabled confirm and the error", () => {
    const out = html(h(ConfirmBody, { ...base, destructive: true, typeToConfirm: "web", error: "Boom" }));
    expect(out).toContain("Remove web?");
    expect(out).toContain("to confirm");
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('role="alert"');
    expect(out).toMatch(/<button[^>]* disabled=""[^>]*>Remove<\/button>/);
  });
  it("is busy while pending and cannot be cancelled", () => {
    const out = html(h(ConfirmBody, { ...base, pending: true }));
    expect(out).toContain('aria-busy="true"');
    expect(out).toMatch(/<button[^>]* disabled=""[^>]*>Cancel<\/button>/);
  });
  it("has no typed field without a name", () => {
    expect(html(h(ConfirmBody, base))).not.toContain("to confirm");
  });
});

describe("toastCopy", () => {
  it("is one template without trailing periods", () => {
    expect(toastCopy.saved("web")).toBe("Saved web");
    expect(toastCopy.removed("server prod.")).toBe("Removed server prod");
    expect(toastCopy.failed("saved", "web")).toBe("Could not save web");
    expect(toastCopy.done("restored", " db ")).toBe("Restored db");
  });
});

describe("fields", () => {
  it("points aria-describedby at the hint and the error that exist, and marks only an error as invalid", () => {
    expect(describeField("name", true, "Required")).toEqual({ id: "name", "aria-invalid": true, "aria-describedby": "name-hint name-error" });
    expect(describeField("name", true, undefined)).toEqual({ id: "name", "aria-invalid": undefined, "aria-describedby": "name-hint" });
    expect(describeField("name", false, undefined)).toEqual({ id: "name", "aria-invalid": undefined, "aria-describedby": undefined });
  });
  it("marks the minority, never both, and ties the label to the control", () => {
    const shell = (props: object) => html(h(Field, { id: "f", label: "Name", ...props }, h("input", { id: "f" })));
    expect(shell({})).not.toMatch(/\((required|optional)\)/);
    expect(shell({ optional: true })).toContain("(optional)");
    const both = shell({ required: true, optional: true });
    expect(both).toContain("(required)");
    expect(both).not.toContain("(optional)");
    expect(shell({})).toMatch(/<label[^>]*for="f"/);
  });
  it("prints the error as an alert with the id describeField points at", () => {
    const out = html(h(TextField, { id: "url", label: "Agent URL", hint: "Where it listens", error: "Not a URL", defaultValue: "x" }));
    expect(out).toContain('name="url"');
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('aria-describedby="url-hint url-error"');
    expect(out).toMatch(/id="url-error" role="alert"/);
  });
  it("names a group of controls by its legend and describes it by its notes", () => {
    const out = html(h(Field, { id: "g", label: "Scope", hint: "Pick one", error: "Pick one", group: true }, h("span", null, "x")));
    expect(out).toMatch(/^<fieldset[^>]*aria-describedby="g-hint g-error"[^>]*><legend/);
  });
  it("keeps spellcheck off unless asked, and passes attributes through", () => {
    const out = html(h(TextField, { id: "pw", label: "Password", type: "password", autoComplete: "current-password" }));
    expect(out).toContain('type="password"');
    expect(out).toContain('autoComplete="current-password"');
    expect(out).toContain('spellCheck="false"');
    expect(html(h(TextAreaField, { id: "ca", label: "CA", error: "Not PEM" }))).toContain('aria-describedby="ca-error"');
  });
  it("shows a stored secret as Set with Replace and no input; an input when nothing is stored or it failed", () => {
    const set = html(h(SecretField, { id: "token", label: "API token", isSet: true, hint: "Never shown again" }));
    expect(set).toContain("Set");
    expect(set).toContain("Replace");
    expect(set).not.toContain("<input");
    const empty = html(h(SecretField, { id: "token", label: "API token", isSet: false }));
    expect(empty).toContain('name="token"');
    expect(empty).toContain('type="password"');
    expect(html(h(SecretField, { id: "token", label: "API token", isSet: true, error: "Too short" }))).toContain('aria-invalid="true"');
  });
});

describe("a server that does not answer", () => {
  const servers = [{ id: "s 1", name: "prod" }];
  it("says it cannot tell and links to the server instead of an empty state", () => {
    const out = html(h(CantTell, { servers, what: "Jobs" }));
    expect(out).toContain('href="/servers/s%201"');
    expect(out).toContain("Open prod");
    expect(out).toContain("there may well be some");
  });
  it("names the missing part above partial data, and nothing when every server answered", () => {
    expect(html(h(UnansweredNotice, { servers, what: "Deployments" }))).toContain("missing");
    expect(html(h(UnansweredNotice, { servers: [], what: "Deployments" }))).toBe("");
  });
});

describe("ImageRef", () => {
  it("never cuts the tag of a long reference: the tag is a chip next to the shortened repository", () => {
    const out = html(h(ImageRef, { value: "registry.example.com/team/platform/services/checkout-api:v1.4.2" }));
    expect(out).toContain("…");
    expect(out).toContain(">v1.4.2<");
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}

describe("one confirmation and one gating pattern", () => {
  const files = [...walk("components"), ...walk("app")];
  it("has no window.confirm", () => {
    expect(files.filter((f) => readFileSync(f, "utf8").includes("window.confirm"))).toEqual([]);
  });
  it("never says 'Needs the deploy secret'", () => {
    expect(files.filter((f) => readFileSync(f, "utf8").includes("Needs the deploy secret"))).toEqual([]);
  });
});
