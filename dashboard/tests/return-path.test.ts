import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "@/lib/password";
import { RETURN_COOKIE, loginHref, returnPath } from "@/lib/return-path";

describe("the page a sign-in ends on", () => {
  it("is the page that was asked for, with its query and without the marker of the hop", () => {
    expect(returnPath("/deployments/d-1?server=s1&hop=1")).toBe("/deployments/d-1?server=s1");
    expect(loginHref("/projects/shop?env=staging")).toBe("/login?next=%2Fprojects%2Fshop%3Fenv%3Dstaging");
    expect(loginHref("/")).toBe("/login");
  });

  it("is never another site, however it is written", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/%5cevil.example/../..//evil.example", "/..//evil.example", "/\t/evil.example", "/\n/evil.example", "javascript:alert(1)", "evil", "", null, undefined, `/${"a".repeat(2000)}`]) {
      const to = returnPath(bad);
      expect(new URL(to, "https://keelson.example.com").origin, String(bad)).toBe("https://keelson.example.com");
      expect(to.startsWith("//"), String(bad)).toBe(false);
    }
  });

  it("is never the sign-in, the setup, or something that is not a page", () => {
    for (const p of ["/login", "/login/verify", "/setup", "/welcome", "/api/dashboard-backup", "/install", "/x/../login"]) expect(returnPath(p), p).toBe("/");
    expect(returnPath("/loginhistory")).toBe("/loginhistory");
  });
});

describe("the proxy, for a page that is opened", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keelson-return-"));
  const saved = { hash: process.env.KEELSON_ADMIN_PASSWORD_HASH, dir: process.env.KEELSON_DASHBOARD_DATA_DIR };
  let ask: (path: string, headers?: Record<string, string>, method?: string) => Promise<Response>;
  let cookie: string;
  beforeAll(async () => {
    process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
    process.env.KEELSON_ADMIN_PASSWORD_HASH = hashPassword("operator-password-1");
    const [{ proxy }, token] = await Promise.all([import("@/proxy"), import("@/lib/session-token")]);
    cookie = `${token.SESSION_COOKIE}=${await token.signToken("session", { sid: "abc" }, 60)}`;
    ask = (p, headers = {}, method = "GET") => proxy(new NextRequest(`http://dash.example.com${p}`, { method, headers }));
  });
  afterAll(() => {
    for (const [k, v] of [["KEELSON_ADMIN_PASSWORD_HASH", saved.hash], ["KEELSON_DASHBOARD_DATA_DIR", saved.dir]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const kept = (res: Response) => decodeURIComponent(new RegExp(`${RETURN_COOKIE}=([^;]*)`).exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "");
  const location = (res: Response) => new URL(res.headers.get("location")!, "http://dash.example.com");
  const VISIT = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

  it("remembers it on the way to the sign-in, and nothing for a page the browser fetches ahead", async () => {
    const res = await ask("/deployments/d-1?server=s1");
    expect(location(res).pathname).toBe("/login");
    expect(kept(res)).toBe("/deployments/d-1?server=s1");
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(kept(await ask("/projects", { "sec-fetch-dest": "empty" }))).toBe("");
    expect(kept(await ask("/"))).toBe("");
  });

  it("takes it from a page whose session was over, and never another site's", async () => {
    const res = await ask("/login?next=%2Factivity&error=locked");
    expect(location(res).search).toBe("?error=locked");
    expect(kept(res)).toBe("/activity");
    expect(kept(await ask("/login?next=%2F%2Fevil.example"))).toBe("");
  });

  it("goes once through a page of its own when it is opened from another site, then to the sign-in", async () => {
    const hop = await ask("/deployments/d-1", VISIT);
    expect(hop.status).toBe(200);
    expect(await hop.text()).toContain("url=/deployments/d-1?hop=1");
    const out = await ask("/deployments/d-1?hop=1", { ...VISIT, "sec-fetch-site": "same-origin" });
    expect(location(out).pathname).toBe("/login");
    expect(kept(out)).toBe("/deployments/d-1");
  });

  it("drops the marker once signed in", async () => {
    const res = await ask("/deployments/d-1?server=s1&hop=1", { cookie });
    expect(`${location(res).pathname}${location(res).search}`).toBe("/deployments/d-1?server=s1");
  });

  it("gives the hop to nothing but a page somebody opens: not a form, a frame, an image nor the API", async () => {
    for (const [headers, method, p] of [
      [VISIT, "POST", "/deployments/d-1"],
      [{ ...VISIT, "sec-fetch-dest": "iframe" }, "GET", "/deployments/d-1"],
      [{ ...VISIT, "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" }, "GET", "/deployments/d-1"],
      [VISIT, "GET", "/api/dashboard-backup"],
    ] as const) {
      const res = await ask(p, headers, method);
      expect([307, 401], `${method} ${p}`).toContain(res.status);
    }
  });
});
