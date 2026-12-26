import { z } from "zod";
import type { Parsed } from "@/lib/connections-input";
import type { SetChannelsInput, SetThresholdsInput } from "@/lib/ops/notifications";

// What the notification actions take from the browser, checked structurally before anything else: a server action is a public
// endpoint and its arguments are whatever a client sent. What the values mean (is it a notification channel, is it a duration)
// is the operation's to say.

const word = z.string().min(1).max(64);
const list = z.array(z.string().min(1).max(128)).max(200);
const hash = z.string().min(1).max(128);
const comment = z.string().max(500).optional();

const channels = z
  .object({
    serverId: word,
    scope: z.enum(["server", "project"]),
    project: word.optional(),
    channels: list,
    events: list.nullable().optional(),
    baseHash: hash,
    comment,
  })
  .strict();

const thresholds = z
  .object({
    serverId: word,
    events: list.nullable().optional(),
    diskPercent: z.number().nullable().optional(),
    memoryPercent: z.number().nullable().optional(),
    certWarnDays: z.number().nullable().optional(),
    cooldown: z.string().max(64).nullable().optional(),
    baseHash: hash,
    comment,
  })
  .strict();

const links = z.object({ serverId: word, on: z.boolean(), baseHash: hash }).strict();

const server = z.object({ serverId: word }).strict();

function parse<T>(schema: z.ZodType<T>, raw: unknown): Parsed<T> {
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, error: "That request is not well formed." };
}

export const parseSetChannels = (raw: unknown): Parsed<SetChannelsInput & { serverId: string }> => parse(channels, raw);
export const parseSetThresholds = (raw: unknown): Parsed<SetThresholdsInput & { serverId: string }> => parse(thresholds, raw);
export const parseSetLinks = (raw: unknown): Parsed<{ serverId: string; on: boolean; baseHash: string }> => parse(links, raw);
export const parseServer = (raw: unknown): Parsed<{ serverId: string }> => parse(server, raw);
