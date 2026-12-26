import { describe, expect, it } from "vitest";
import {
  ACTION_OUTCOMES,
  BACKUP_STATES,
  CAPABILITY_STATES,
  CONNECTION_STATES,
  CONTAINER_STATES,
  DEPLOYMENTS,
  DELIVERY_OUTCOMES,
  DOMAIN_CHECKS,
  JOB_RUNS,
  NOTIFICATIONS,
  PROXY_STATES,
  SERVER_STATES,
  SERVICE_STATES,
  STEPS,
  WAITING,
  containerStatus,
  deploymentStatus,
  eventStatus,
  jobRunStatus,
  serverStatus,
  serviceStatus,
  stepStatus,
  type StatusView,
} from "@/lib/status-core";
import type { DeploymentStatus, ServiceState, StepStatus } from "@/contract/types";

const TONES = ["success", "warning", "danger", "info", "muted"];

const DOMAINS: Record<string, Record<string, StatusView>> = {
  SERVICE_STATES,
  DEPLOYMENTS,
  WAITING,
  STEPS,
  JOB_RUNS,
  BACKUP_STATES,
  DELIVERY_OUTCOMES,
  NOTIFICATIONS,
  CONNECTION_STATES,
  DOMAIN_CHECKS,
  ACTION_OUTCOMES,
  CONTAINER_STATES,
  SERVER_STATES,
  PROXY_STATES,
  CAPABILITY_STATES,
};

describe("the status vocabulary", () => {
  for (const [name, map] of Object.entries(DOMAINS)) {
    it(`${name}: every state has a known tone and a capitalised label`, () => {
      expect(Object.keys(map).length).toBeGreaterThan(0);
      for (const [state, view] of Object.entries(map)) {
        expect(TONES, `${name}.${state}`).toContain(view.tone);
        expect(view.label, `${name}.${state}`).toMatch(/^[A-Z]/);
      }
    });
  }

  it("has a state for every state of the contract", () => {
    const services: ServiceState[] = ["live", "down", "degraded", "stopped", "blocked", "stale", "unknown"];
    const deployments: DeploymentStatus[] = ["pending", "running", "succeeded", "failed", "rolled_back", "rollback_failed", "cancelled", "blocked"];
    const steps: StepStatus[] = ["pending", "running", "done", "failed", "skipped"];
    expect(Object.keys(SERVICE_STATES).sort()).toEqual([...services].sort());
    expect(Object.keys(DEPLOYMENTS).sort()).toEqual([...deployments].sort());
    expect(Object.keys(STEPS).sort()).toEqual([...steps].sort());
  });

  it("uses one word and one tone for the same thing in two domains", () => {
    expect(DEPLOYMENTS.succeeded.tone).toBe(JOB_RUNS.succeeded.tone);
    expect(DEPLOYMENTS.failed).toEqual(JOB_RUNS.failed);
    expect(STEPS.done.label).toBe(DEPLOYMENTS.succeeded.label);
  });

  it("says a service stopped on purpose is not an outage, and a reserved capability is Planned, never active", () => {
    expect(serviceStatus("stopped").tone).toBe("muted");
    expect(serviceStatus("down").tone).toBe("danger");
    expect(CAPABILITY_STATES.R).toEqual({ tone: "muted", label: "Planned" });
    expect(CAPABILITY_STATES.I.tone).toBe("success");
  });
});

describe("a deployment's status", () => {
  it("says what a pending deployment waits for", () => {
    expect(deploymentStatus("pending", { waitingFor: "approval" })).toEqual({ tone: "warning", label: "Awaiting approval" });
    expect(deploymentStatus("pending", { waitingFor: "slot" })).toMatchObject({ label: "Queued", live: true });
    expect(deploymentStatus("pending")).toMatchObject({ label: "Pending" });
  });

  it("tells a roll back that worked from the agent's automatic rollback", () => {
    expect(deploymentStatus("succeeded", { trigger: "rollback", version: "v1" })).toEqual({ tone: "success", label: "Rolled back to v1" });
    expect(deploymentStatus("succeeded", { trigger: "rollback", version: `keelson-local/shop-web:${"a".repeat(40)}` }).label).toBe(`Rolled back to ${"a".repeat(12)}`);
    expect(deploymentStatus("succeeded", { trigger: "rollback" }).label).toBe("Rolled back");
    expect(deploymentStatus("rolled_back", { trigger: "manual" }).label).toBe("Deploy rolled back");
    expect(deploymentStatus("succeeded", { trigger: "manual" }).label).toBe("Succeeded");
  });

  it("keeps a status it does not know readable", () => {
    expect(deploymentStatus("exploded")).toEqual({ tone: "muted", label: "Exploded" });
    expect(stepStatus("later")).toEqual({ tone: "muted", label: "Later" });
    expect(jobRunStatus("weird").label).toBe("Weird");
    expect(stepStatus("done").label).toBe("Succeeded");
  });
});

describe("containers", () => {
  it("capitalises Docker's state and tells a running one apart by its health check", () => {
    expect(containerStatus("exited")).toEqual({ tone: "danger", label: "Stopped" });
    expect(containerStatus("weird")).toEqual({ tone: "muted", label: "Weird" });
    expect(containerStatus("running", "unhealthy").tone).toBe("danger");
    expect(containerStatus("running", "starting")).toMatchObject({ label: "Starting", live: true });
    expect(containerStatus("running", "healthy").label).toBe("Healthy");
    expect(containerStatus("running").label).toBe("Running");
  });
});

describe("a server's status", () => {
  const attention = { tone: "warning" as const, label: "2 things need attention", count: 2 };
  it("is Online when it answers and nothing needs attention, else the attention verdict", () => {
    expect(serverStatus({ reach: "up" })).toBe(SERVER_STATES.online);
    expect(serverStatus({ reach: "up", attention: { ...attention, count: 0 } })).toBe(SERVER_STATES.online);
    expect(serverStatus({ reach: "up", attention })).toEqual({ tone: "warning", label: "2 things need attention" });
  });

  it("is Connecting until it has answered, Offline for a machine that connects out and Unreachable otherwise", () => {
    expect(serverStatus({ reach: "loading", attention })).toBe(SERVER_STATES.loading);
    expect(serverStatus({ reach: "down", machine: true })).toBe(SERVER_STATES.offline);
    expect(serverStatus({ reach: "down" })).toBe(SERVER_STATES.unreachable);
  });

  it("carries an event's own status fields", () => {
    expect(eventStatus({ tone: "info", status: "Running", live: true })).toEqual({ tone: "info", label: "Running", live: true });
    expect(eventStatus({ tone: "muted", status: "Done" })).toEqual({ tone: "muted", label: "Done" });
  });
});
