import { describe, expect, it } from "vitest";
import type { ImageScan, SeverityCounts, Vulnerability } from "@/contract/types";
import { acceptanceProblems, acceptOps, acceptTargets, FINDINGS_SHOWN, findingHref, findingsSummary, imageHref, imageStatus, imagesProblem, parseImageSelection, scansDescription, sortedImages, untaggedDigest, viewFindings } from "@/lib/image-scan-core";
import { IMAGE_SCANS } from "@/lib/status-core";

const counts = (c: Partial<SeverityCounts> = {}): SeverityCounts => ({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0, ...c });
const scan = (s: Partial<ImageScan> = {}): ImageScan => ({ id: "a".repeat(64), image: "web:v1", used_by: [], scanned_at: "2026-12-24T22:00:00Z", found: counts(), fixable: counts(), accepted_fixable: counts(), ...s });
const vuln = (v: Partial<Vulnerability> = {}): Vulnerability => ({ id: "CVE-1", severity: "critical", package: "openssl", installed: "3.0", ...v });

describe("the address of an image", () => {
  it("goes back to what it was made from", () => {
    const s = { id: "b".repeat(64), view: "serious" as const };
    const url = new URL(imageHref("s1", s), "http://x");
    expect(url.pathname).toBe("/servers/s1/images");
    expect(parseImageSelection(Object.fromEntries(url.searchParams))).toEqual(s);
  });
  it("ignores what is not an image or a view", () => {
    expect(parseImageSelection({ image: "../secrets", show: "everything" })).toEqual({ view: "fix" });
  });
});

describe("what the scan of an image asks for", () => {
  it.each([
    ["not scanned yet", scan({ scanned_at: undefined }), IMAGE_SCANS.waiting],
    ["a first scan that failed", scan({ scanned_at: undefined, error: "no" }), IMAGE_SCANS.failed],
    ["a critical one with a fix", scan({ found: counts({ critical: 2 }), fixable: counts({ critical: 1 }) }), IMAGE_SCANS.update],
    ["the same, after a scan that failed", scan({ error: "no", found: counts({ critical: 2 }), fixable: counts({ critical: 1 }) }), IMAGE_SCANS.update],
    ["a critical one without a fix", scan({ found: counts({ critical: 1 }) }), IMAGE_SCANS.unfixed],
    ["every fixable critical one accepted", scan({ found: counts({ critical: 1 }), fixable: counts({ critical: 1 }), accepted_fixable: counts({ critical: 1 }) }), IMAGE_SCANS.accepted],
    ["one of two accepted", scan({ found: counts({ critical: 2 }), fixable: counts({ critical: 2 }), accepted_fixable: counts({ critical: 1 }) }), IMAGE_SCANS.update],
    ["accepted ones beside one without a fix", scan({ found: counts({ critical: 2 }), fixable: counts({ critical: 1 }), accepted_fixable: counts({ critical: 1 }) }), IMAGE_SCANS.unfixed],
    ["an agent from before the acceptances", scan({ found: counts({ critical: 1 }), fixable: counts({ critical: 1 }), accepted_fixable: undefined }), IMAGE_SCANS.update],
    ["high ones only", scan({ found: counts({ high: 9 }), fixable: counts({ high: 9 }) }), IMAGE_SCANS.ok],
  ])("%s", (_, s, want) => {
    expect(imageStatus(s)).toEqual(want);
  });
  it("puts what to update first", () => {
    const list = [scan({ image: "b" }), scan({ image: "a" }), scan({ image: "unfixed", found: counts({ critical: 9 }) }), scan({ image: "fixable", found: counts({ critical: 1 }), fixable: counts({ critical: 1 }) })];
    expect(sortedImages(list).map((s) => s.image)).toEqual(["fixable", "unfixed", "a", "b"]);
  });
});

it("shortens the name of an image that has lost its tag", () => {
  expect(untaggedDigest(`sha256:${"721873c34ceb".padEnd(64, "0")}`)).toBe("721873c34ceb");
  expect(untaggedDigest("nginx:1.29-alpine")).toBeUndefined();
});

describe("the findings", () => {
  const list = [vuln({ id: "1", fixed: "3.1" }), vuln({ id: "2" }), vuln({ id: "3", severity: "low", fixed: "2" }), vuln({ id: "4", severity: "medium" })];
  it("lists what an update fixes, what is serious, or all", () => {
    expect(viewFindings(list, "fix").map((v) => v.id)).toEqual(["1", "3"]);
    expect(viewFindings(list, "serious").map((v) => v.id)).toEqual(["1", "2"]);
    expect(viewFindings(list, "all")).toHaveLength(4);
  });
  it("says when it does not show them all", () => {
    expect(findingsSummary(1, "fix", false)).toBe("1 known vulnerability that an update fixes.");
    expect(findingsSummary(FINDINGS_SHOWN + 1, "all", true)).toBe("301 known vulnerabilities, the worst 300 shown. The image has more: the agent keeps the worst 2,000.");
  });
  it("links only to https", () => {
    expect(findingHref(vuln({ url: "https://avd.aquasec.com/nvd/cve-1" }))).toBe("https://avd.aquasec.com/nvd/cve-1");
    expect(findingHref(vuln({ url: "javascript:alert(1)" }))).toBeUndefined();
    expect(findingHref(vuln())).toBeUndefined();
  });
});

it("says how often the images are scanned", () => {
  const every = (every_seconds: number) => scansDescription({ enabled: true, every_seconds, scanner: "Trivy 1", items: [] });
  expect(every(86400)).toContain("every day");
  expect(every(172800)).toContain("every 2 days");
  expect(every(43200)).toContain("every 12 hours");
  expect(every(3600)).toContain("every hour");
});

it("reads a 404 as an agent that is too old", () => {
  expect(imagesProblem(404, "no such route").title).toContain("does not scan");
  expect(imagesProblem(500, "boom").text).toBe("boom");
});

describe("accepting a vulnerability", () => {
  const target = { project: "shop", service: "web", env: "production" };
  const entry = { id: "CVE-1", reason: " not reachable ", until: "2027-03-01" };
  const written = { id: "CVE-1", reason: "not reachable", until: "2027-03-01" };
  const doc = (run: unknown, environments?: unknown) => ({ services: { web: { kind: "container", run } }, environments });
  const path = ["services", "web", "run", "vulnerabilities", "ignore"];

  it("starts the list of a service that has none", () => {
    expect(acceptOps(doc(undefined), target, entry)).toEqual([{ op: "set", path, value: [written] }]);
    expect(acceptOps(doc({ vulnerabilities: { block: "high" } }), target, { ...entry, until: "" })).toEqual([{ op: "set", path, value: [{ id: "CVE-1", reason: "not reachable" }] }]);
  });
  it("adds to a list, and replaces an entry that expired", () => {
    const run = { vulnerabilities: { ignore: [{ id: "CVE-0", reason: "a" }, { id: "cve-1", reason: "b", until: "2020-01-01" }] } };
    expect(acceptOps(doc(run), target, { ...entry, id: "CVE-2" })).toEqual([{ op: "insert", path, value: { ...written, id: "CVE-2" } }]);
    expect(acceptOps(doc(run), target, entry)).toEqual([{ op: "set", path: [...path, 1], value: written }]);
  });
  it("writes where the list that applies is: an environment's, or the one it copies", () => {
    const environments = { production: {}, staging: { from: "qa" }, qa: { services: { web: { run: { vulnerabilities: { ignore: [] } } } } } };
    expect(acceptOps(doc({ vulnerabilities: { ignore: [] } }, environments), { ...target, env: "staging" }, entry)).toEqual([
      { op: "insert", path: ["environments", "qa", "services", "web", "run", "vulnerabilities", "ignore"], value: written },
    ]);
    expect(acceptOps(doc(undefined, environments), { ...target, env: "pr-4" }, entry)).toEqual([{ op: "set", path, value: [written] }]);
    const previews = { ...environments, previews: { from: "staging" } };
    expect(acceptOps(doc(undefined, previews), { ...target, env: "pr-4" }, entry)?.[0]?.path).toEqual(["environments", "qa", "services", "web", "run", "vulnerabilities", "ignore"]);
  });
  it("does nothing for a service the file does not have", () => {
    expect(acceptOps(doc(undefined), { ...target, service: "api" }, entry)).toBeUndefined();
  });
  it("offers the services of the image that have not accepted it, each once", () => {
    const users = [
      { container: "shop-web-1", project: "shop", service: "web", env: "production" },
      { container: "shop-web-2", project: "shop", service: "web", env: "staging" },
      { container: "shop-api-1", project: "shop", service: "api", env: "production" },
      { container: "caddy" },
    ];
    expect(acceptTargets(users, vuln()).map((t) => `${t.service}@${t.env}`)).toEqual(["web@production", "api@production"]);
    const accepted = vuln({ acceptances: [{ project: "shop", service: "web", env: "production", reason: "x" }] });
    expect(acceptTargets(users, accepted).map((t) => `${t.service}@${t.env}`)).toEqual(["web@staging", "api@production"]);
  });
  it("asks why, and refuses a day that passed", () => {
    expect(acceptanceProblems({ id: "CVE-1", reason: "  ", until: "" }, "2026-12-25")).toHaveProperty("reason");
    expect(acceptanceProblems({ id: "CVE-1", reason: "x", until: "2026-12-24" }, "2026-12-25")).toHaveProperty("until");
    expect(acceptanceProblems({ id: "CVE-1", reason: "x", until: "2026-12-25" }, "2026-12-25")).toEqual({});
  });
});
