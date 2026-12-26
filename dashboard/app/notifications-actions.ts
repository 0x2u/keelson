"use server";

import { publicUrl } from "@/lib/env";
import { parseServer, parseSetChannels, parseSetLinks, parseSetThresholds } from "@/lib/notifications-input";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { setChannels, setLinks, setThresholds, testNotifications, type NotificationsOutcome } from "@/lib/ops/notifications";
import type { TestResult } from "@/contract/types";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The writes of the Notifications page: thin wrappers over lib/ops/notifications, which the operator API and the MCP call too.
// Choosing where alerts go decides where a server's events and their text are sent, so it needs the unlock (the policy is
// lib/step-up-core.ts: the `channels` key is not one that only moves a time or a count). Which events and thresholds raise an
// alert do not need it, and a test only writes on channels that are already configured.

const PAGE = ["/settings/notifications"];

export async function setChannelsAction(raw: unknown): Promise<ActionOutcome<NotificationsOutcome>> {
  await requireSession();
  const input = parseSetChannels(raw);
  if (!input.ok) return refusal(input.error, "invalid");
  const { serverId, ...change } = input.value;
  const locked = await stepUpError(stepUp.configEdit([{ op: "set", path: ["notifications", "channels"] }]), `set the channels of ${change.scope === "project" ? `project ${change.project}` : "the server"}`);
  if (locked) return refusal(locked);
  const refresh = change.scope === "project" ? [{ kind: "project" as const, project: change.project as string }] : [{ kind: "connections" as const }, { kind: "info" as const }];
  return runOp(serverId, (ctx) => setChannels(ctx, change), { refresh, paths: PAGE });
}

export async function setThresholdsAction(raw: unknown): Promise<ActionOutcome<NotificationsOutcome>> {
  await requireSession();
  const input = parseSetThresholds(raw);
  if (!input.ok) return refusal(input.error, "invalid");
  const { serverId, ...rules } = input.value;
  return runOp(serverId, (ctx) => setThresholds(ctx, rules), { refresh: [{ kind: "info" }], paths: PAGE });
}

/** The address is this dashboard's own, never one the browser names. */
export async function setAlertLinksAction(raw: unknown): Promise<ActionOutcome<NotificationsOutcome>> {
  await requireSession();
  const input = parseSetLinks(raw);
  if (!input.ok) return refusal(input.error, "invalid");
  const { serverId, on, baseHash } = input.value;
  const locked = await stepUpError(stepUp.configEdit([{ op: "set", path: ["notifications", "dashboard_url"] }]), "change what the alerts link to");
  if (locked) return refusal(locked);
  const url = publicUrl()?.origin ?? null;
  if (on && url === null) return refusal("This dashboard does not know its own address: set KEELSON_PUBLIC_URL first.", "invalid");
  return runOp(serverId, (ctx) => setLinks(ctx, { baseHash, url: on ? url : null }), { refresh: [{ kind: "info" }], paths: PAGE });
}

export async function testNotificationsAction(raw: unknown): Promise<ActionOutcome<TestResult>> {
  await requireSession();
  const input = parseServer(raw);
  if (!input.ok) return refusal(input.error, "invalid");
  return runOp(input.value.serverId, (ctx) => testNotifications(ctx), { refresh: [], paths: [] });
}
