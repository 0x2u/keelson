import type { ErrorBody, ErrorCode, ErrorReason, Issue, Ref } from "@/contract/types";

// The pure half of the agent client: what a failure looks like, how a query is written, what a server-sent frame is.
// No network, no server-only: the transport is lib/agent.ts.

/** The `{ref}` path segment of a service: "project/service@env", which `pathOf` escapes as one segment. */
export const refKey = (r: Ref): string => `${r.project}/${r.service}@${r.env}`;

/** The parts of a service's reference, `project/service@env`; undefined for anything else. */
export function parseRef(ref: string): Ref | undefined {
  const m = /^([^/@]+)\/([^/@]+)@([^/@]+)$/.exec(ref);
  return m ? { project: m[1], service: m[2], env: m[3] } : undefined;
}

/** Every code an agent may answer; an answer whose code is not here is not an ErrorBody of this API. */
const ERROR_CODES: Record<ErrorCode, true> = {
  invalid: true,
  changed: true,
  busy: true,
  not_found: true,
  unauthorized: true,
  forbidden: true,
  conflict: true,
  unavailable: true,
  internal: true,
};

/** A failure talking to an agent: status 0 means it could not be reached. */
export class AgentError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The agent's ErrorBody, when the answer was one. */
    readonly body?: ErrorBody,
  ) {
    super(message);
    this.name = "AgentError";
  }

  /** The agent's stable name for the failure; undefined when it never answered or answered something else. */
  get code(): ErrorCode | undefined {
    return this.body?.code;
  }

  /** The finer kind of the failure, for the requests that document some (enabling the proxy); undefined otherwise. */
  get reason(): ErrorReason | undefined {
    return this.body?.reason;
  }

  /** The problems found in a document the request carried. */
  get issues(): Issue[] {
    return this.body?.issues ?? [];
  }

  /** The current hash of the document, with `changed`. */
  get hash(): string | undefined {
    return this.body?.hash;
  }
}

/** Somebody else changed the document: `hash` is the current one. */
export const isChanged = (err: unknown): err is AgentError => err instanceof AgentError && err.code === "changed";
/** The request or the document it carries is refused: `issues` says where. */
export const isInvalid = (err: unknown): err is AgentError => err instanceof AgentError && err.code === "invalid";
/** The agent cannot take the request now and will later (another deployment, a full queue). */
export const isBusy = (err: unknown): err is AgentError => err instanceof AgentError && err.code === "busy";
export const isNotFound = (err: unknown): err is AgentError => err instanceof AgentError && err.code === "not_found";
/** The change contradicts the state, or needs `force` (the issues list what asks for it). */
export const isConflict = (err: unknown): err is AgentError => err instanceof AgentError && err.code === "conflict";
/** The agent never answered (network, TLS, relay not connected). */
export const isUnreachable = (err: unknown): err is AgentError => err instanceof AgentError && err.status === 0;

/** Reads an answer as an ErrorBody; undefined for anything else (a router's plain 404, an HTML page of a proxy). */
export function parseErrorBody(value: unknown): ErrorBody | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.error !== "string" || typeof v.code !== "string" || !Object.hasOwn(ERROR_CODES, v.code)) return undefined;
  return {
    error: v.error,
    code: v.code as ErrorCode,
    ...(typeof v.reason === "string" ? { reason: v.reason as ErrorReason } : {}),
    ...(Array.isArray(v.issues) ? { issues: v.issues as Issue[] } : {}),
    ...(typeof v.hash === "string" ? { hash: v.hash } : {}),
  };
}

/** Removes secrets from text that is about to be shown: an error must never carry the credentials it was made with. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret !== "") out = out.split(secret).join("[redacted]");
  return out;
}

/**
 * The query string of a request, `?a=1&b=2` or "": keys in a stable order (the signature covers it), absent and empty values
 * left out, an array as repeated keys.
 */
export function queryString(query: object | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const key of Object.keys(query).sort()) {
    const value = (query as Record<string, unknown>)[key];
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one === undefined || one === null || one === "") continue;
      params.append(key, String(one));
    }
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** A small bounded cache of answers by ETag: the least recently used goes first. The body is kept as text so a hit is a fresh copy. */
export class EtagCache {
  private readonly entries = new Map<string, { etag: string; body: string }>();

  constructor(private readonly max = 400) {}

  get(key: string): { etag: string; body: string } | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, etag: string, body: string): void {
    this.entries.delete(key);
    this.entries.set(key, { etag, body });
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** One frame of a server-sent event stream. */
export interface SseFrame {
  /** The `id:` of the frame (the sequence number to resume from); undefined when it has none. */
  id?: string;
  event: string;
  data: string;
}

/**
 * An incremental parser of a text/event-stream: feed it chunks, get the complete frames. A frame ends at a blank line; comment
 * lines (the keep-alive) are ignored; a frame with no data is not a frame. Memory is bounded: a frame beyond `maxFrameBytes`
 * is dropped, and the stream goes on.
 */
export class SseParser {
  private buffer = "";
  private discarding = false;

  constructor(private readonly maxFrameBytes = 1 << 20) {}

  push(chunk: string): SseFrame[] {
    this.buffer += chunk.replace(/\r\n?/g, "\n");
    const frames: SseFrame[] = [];
    for (let end = this.buffer.indexOf("\n\n"); end >= 0; end = this.buffer.indexOf("\n\n")) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      if (this.discarding) {
        this.discarding = false;
        continue;
      }
      const frame = parseBlock(block);
      if (frame) frames.push(frame);
    }
    if (this.buffer.length > this.maxFrameBytes) {
      this.buffer = "";
      this.discarding = true;
    }
    return frames;
  }
}

function parseBlock(block: string): SseFrame | undefined {
  let id: string | undefined;
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "id") id = value;
    else if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0) return undefined;
  return { ...(id === undefined ? {} : { id }), event, data: data.join("\n") };
}

/** The delay before the next attempt to reconnect: exponential from `base`, capped, with up to a quarter of jitter (`random` in [0,1)). */
export function backoffMs(attempt: number, random: number, base = 500, cap = 30_000): number {
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempt));
  return Math.round(exp * (0.75 + 0.25 * random));
}
