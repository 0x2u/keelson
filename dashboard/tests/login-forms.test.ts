import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-login-forms-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

vi.mock("@/lib/session", () => ({ requireSession: async () => {}, clientInfo: async () => ({ ip: "127.0.0.1" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {}, useRouter: () => ({ refresh: () => {} }) }));

const { LoginForm, SecondFactorForm } = await import("@/components/auth/forms");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the sign-in forms", () => {
  it("labels the password field and turns off the browser's validation bubbles", () => {
    const html = renderToStaticMarkup(createElement(LoginForm, { showPasskey: false, named: false }));
    expect(html).toContain("noValidate");
    expect(html).toMatch(/<label[^>]*for="password"[^>]*>Password/);
    expect(html).toMatch(/<input[^>]*id="password"/);
    expect(html).not.toMatch(/<input[^>]*\srequired/);
  });

  it("asks whose password it is once there are several accounts, and only then", () => {
    const form = (named: boolean) => renderToStaticMarkup(createElement(LoginForm, { showPasskey: false, named }));
    expect(form(true)).toMatch(/<input[^>]*name="login"/);
    expect(form(false)).not.toContain('name="login"');
  });

  it("ties the verification code to its hint and turns off native validation", () => {
    const html = renderToStaticMarkup(createElement(SecondFactorForm, { showPasskey: false }));
    expect(html).toContain("noValidate");
    expect(html).toMatch(/<label[^>]*for="code"[^>]*>Verification code/);
    const described = /<input[^>]*id="code"[^>]*aria-describedby="([^"]+)"|<input[^>]*aria-describedby="([^"]+)"[^>]*id="code"/.exec(html);
    const hintId = described?.[1] ?? described?.[2] ?? "";
    expect(hintId).not.toBe("");
    expect(html).toMatch(new RegExp(`id="${hintId}"[^>]*>This step stays valid`));
    expect(html).not.toMatch(/<input[^>]*\srequired/);
  });
});
