import { z } from "zod";
import type { CreateInput, RotateInput, ServersInput, UnassignInput, UpdateInput } from "@/lib/ops/connections";
import type { TelegramConnectInput } from "@/lib/ops/telegram";

// What a server action takes from the browser, checked structurally before anything else: a server action is a public
// endpoint, and its arguments are whatever a client sent. The meaning (does this type have this field) is the operation's.

const word = z.string().min(1).max(64);
const values = z.record(z.string().max(128), z.string().max(33_000)).refine((r) => Object.keys(r).length <= 200, "too many values");
const ids = z.array(word).max(500);

const target = { type: word, name: word };

const create = z.object({ ...target, fields: values.optional(), secrets: values.optional(), servers: ids.optional() }).strict();
const update = z.object({ ...target, fields: values }).strict();
const rotate = z.object({ ...target, secrets: values }).strict();
const servers = z.object({ ...target, servers: ids }).strict();
const unassign = z.object({ ...target, servers: ids, forgetUnreachable: z.boolean().optional() }).strict();
const bare = z.object(target).strict();
const removal = z.object({ ...target, forgetUnreachable: z.boolean().optional() }).strict();
const telegramToken = z.object({ token: z.string().max(200) }).strict();
const telegramSetup = z.object({ id: word }).strict();
const telegramChoice = z.object({ id: word, chat: word, name: word, servers: ids }).strict();

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parse<T>(schema: z.ZodType<T>, raw: unknown): Parsed<T> {
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, error: "That request is not well formed." };
}

export const parseCreate = (raw: unknown): Parsed<CreateInput> => parse<CreateInput>(create, raw);
export const parseUpdate = (raw: unknown): Parsed<UpdateInput> => parse<UpdateInput>(update, raw);
export const parseRotate = (raw: unknown): Parsed<RotateInput> => parse<RotateInput>(rotate, raw);
export const parseServers = (raw: unknown): Parsed<ServersInput> => parse<ServersInput>(servers, raw);
export const parseUnassign = (raw: unknown): Parsed<UnassignInput> => parse<UnassignInput>(unassign, raw);
export const parseBare = (raw: unknown): Parsed<{ type: string; name: string }> => parse(bare, raw);
export const parseRemoval = (raw: unknown): Parsed<{ type: string; name: string; forgetUnreachable?: boolean }> => parse(removal, raw);
export const parseTelegramToken = (raw: unknown): Parsed<{ token: string }> => parse(telegramToken, raw);
export const parseTelegramSetup = (raw: unknown): Parsed<{ id: string }> => parse(telegramSetup, raw);
export const parseTelegramChoice = (raw: unknown): Parsed<TelegramConnectInput> => parse<TelegramConnectInput>(telegramChoice, raw);
