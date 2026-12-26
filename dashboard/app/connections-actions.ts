"use server";

import {
  parseBare,
  parseCreate,
  parseRemoval,
  parseRotate,
  parseServers,
  parseTelegramChoice,
  parseTelegramSetup,
  parseTelegramToken,
  parseUnassign,
  parseUpdate,
  type Parsed,
} from "@/lib/connections-input";
import {
  assignConnection,
  createConnection,
  deleteConnection,
  pushConnection,
  rotateConnection,
  testConnection,
  unassignConnection,
  updateConnection,
  type ConnectionOutcome,
  type TestOutcome,
} from "@/lib/ops/connections";
import { runLibraryOp } from "@/lib/ops/library-action";
import { outcome, refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { connectTelegram, startTelegram, telegramChats, type TelegramSetup } from "@/lib/ops/telegram";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";
import type { TelegramChat } from "@/lib/telegram-core";

// The actions of the Connections page and of the picker: thin wrappers over lib/ops/connections, which the operator API and
// the MCP call too. Every one that writes a secret or changes where a credential goes needs the unlock (lib/step-up-core.ts).
// A test only reads what the library holds and asks a service the connection already points at: it never needs it.

const malformed = <T>(p: Extract<Parsed<unknown>, { ok: false }>): ActionOutcome<T> => refusal(p.error, "invalid");

export async function createConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseCreate(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "write"), `create ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => createConnection(ctx, input.value));
}

export async function updateConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseUpdate(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "write"), `update ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => updateConnection(ctx, input.value));
}

export async function rotateConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseRotate(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "write"), `rotate ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => rotateConnection(ctx, input.value));
}

export async function assignConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseServers(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "write"), `assign ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => assignConnection(ctx, input.value));
}

export async function pushConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseBare(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "write"), `push ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => pushConnection(ctx, input.value));
}

export async function unassignConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseUnassign(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "delete"), `unassign ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => unassignConnection(ctx, input.value));
}

export async function deleteConnectionAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseRemoval(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange(input.value.type, input.value.name, "delete"), `delete ${input.value.type}/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => deleteConnection(ctx, input.value));
}

export async function testConnectionAction(raw: unknown): Promise<ActionOutcome<TestOutcome>> {
  await requireSession();
  const input = parseBare(raw);
  if (!input.ok) return malformed(input);
  return runLibraryOp((ctx) => testConnection(ctx, input.value));
}

// The simple setup of a Telegram bot. The token is sent once, checked and kept on this side; the first two steps only ask
// Telegram, the last one writes and asks for the unlock like any new connection.

export async function startTelegramAction(raw: unknown): Promise<ActionOutcome<TelegramSetup>> {
  await requireSession();
  const input = parseTelegramToken(raw);
  if (!input.ok) return malformed(input);
  return outcome(await startTelegram({}, input.value.token.trim()));
}

export async function telegramChatsAction(raw: unknown): Promise<ActionOutcome<{ chats: TelegramChat[] }>> {
  await requireSession();
  const input = parseTelegramSetup(raw);
  if (!input.ok) return malformed(input);
  return outcome(await telegramChats({}, input.value.id));
}

export async function connectTelegramAction(raw: unknown): Promise<ActionOutcome<ConnectionOutcome>> {
  await requireSession();
  const input = parseTelegramChoice(raw);
  if (!input.ok) return malformed(input);
  const locked = await stepUpError(stepUp.connectionChange("telegram", input.value.name, "write"), `create telegram/${input.value.name}`);
  if (locked) return refusal(locked);
  return runLibraryOp((ctx) => connectTelegram(ctx, input.value));
}
