import { describe, expect, it } from "vitest";
import type { ImageScan, SeverityCounts, Vulnerability } from "@/contract/types";
import { FINDINGS_SHOWN, findingHref, findingsSummary, imageHref, imageStatus, imagesProblem, parseImageSelection, scansDescription, sortedImages, untaggedDigest, viewFindings } from "@/lib/image-scan-core";
import { IMAGE_SCANS } from "@/lib/status-core";

const counts = (c: Partial<SeverityCounts> = {}): SeverityCounts => ({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0, ...c });
const scan = (s: Partial<ImageScan> = {}): ImageScan => ({ id: "a".repeat(64), image: "web:v1", used_by: [], scanned_at: "2026-12-24T22:00:00Z", found: counts(), fixable: counts(), ...s });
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
