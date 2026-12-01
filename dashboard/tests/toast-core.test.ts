import { describe, expect, it } from "vitest";
import { ACTION_TOAST_MS, deploymentToast } from "@/lib/toast-core";

describe("toasts that answer", () => {
  it("a deployment names the versions and links to its log for long enough to click", () => {
    const t = deploymentToast("deploy", { deploymentId: "d9", service: "web", from: "v2", to: "v3" });
    expect(t.title).toBe("Deploying web");
    expect(t.description).toBe("v2 → v3");
    expect(t.action).toEqual({ label: "View log", href: "/deployments/d9" });
    expect(t.duration).toBe(ACTION_TOAST_MS);
    expect(t.duration).toBeGreaterThanOrEqual(10_000);
  });
  it("a roll back and a promotion say what they are, with the verbs of the buttons", () => {
    expect(deploymentToast("rollback", { deploymentId: "d", service: "a", from: "v3", to: "v2" }).title).toBe("Rolling back a");
    const p = deploymentToast("promotion", { deploymentId: "d", service: "a", to: "cccccccccccc" });
    expect(p.title).toBe("Promoting a");
    expect(p.description).toBe("cccccccccccc");
  });
});
