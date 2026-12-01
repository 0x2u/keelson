"use server";

import { parseBare, parseCreate, parseRemoval, parseRotate, parseServers, parseUnassign, parseUpdate, type Parsed } from "@/lib/connections-input";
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
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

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
