// Package apitypes is the one description of the agent API v2: the JSON bodies, the query parameters, the endpoint table
// and the conventions of the transport. The agent's handlers, the dashboard's client (through the TypeScript that
// cmd/gentypes writes from these types) and the MCP server all read the API from here, so a field exists in one place.
//
// The types are views: they carry what a client may see and nothing else. No secret value, no path to a secret file and
// no internal identifier of the agent appears in an answer; values travel only in the requests that write them
// (SecretsChange, ConnectionPut, the age identity of a restore) and are never echoed back.
//
// Rules the types follow, so that the generated TypeScript is exact:
//
//   - Every field has a json tag; an embedded struct without a tag is inlined (it becomes `extends` in TypeScript).
//   - A list is never null: an empty one is `[]`. A pointer without omitempty is nullable, with omitempty it is absent.
//   - A time is an RFC 3339 string in UTC. A duration is a number of seconds, named `*_seconds`. A size is bytes.
//   - A string type with constants (ServiceState, DeploymentStatus...) is a closed set the client may switch on.
package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/store"
)

// Prefix is the path every endpoint of this version starts with.
const Prefix = "/v2"

// Headers of the transport.
const (
	// HeaderIdempotencyKey, on a write, makes a retry safe: a request that repeats a key already used with the same method
	// and path within IdempotencyTTL is answered with the recorded response, flagged with HeaderIdempotentReplay, and does
	// nothing again. The same key on another method or path is refused with CodeConflict.
	HeaderIdempotencyKey = "Idempotency-Key"
	// HeaderIdempotentReplay is "true" on a response that was replayed from an idempotency key.
	HeaderIdempotentReplay = "Idempotent-Replayed"
	// HeaderETag is on every read: a strong tag of the body. A client that sends it back in HeaderIfNoneMatch gets 304
	// with no body when nothing changed.
	HeaderETag = "ETag"
	// HeaderIfNoneMatch carries the ETag the client already holds.
	HeaderIfNoneMatch = "If-None-Match"
	// HeaderLastEventID resumes the event stream (GET /v2/events) after the sequence number of the last event received.
	// When that event is older than what the agent keeps, the stream starts with an EventResync event: the client
	// re-reads its snapshots.
	HeaderLastEventID = "Last-Event-ID"
)

// Pagination: every list answers a Page. A list that is always complete (the secrets of a scope, the connections) still
// answers a Page, with no Next.
const (
	// DefaultPageSize is the number of items of a page when the request gives no limit.
	DefaultPageSize = 50
	// MaxPageSize caps the limit a request may ask for; a larger value is lowered to it.
	MaxPageSize = 500
)

// IdempotencyTTL is how long the answer to a write with an idempotency key is kept.
const IdempotencyTTL = store.IdempotencyTTL

// SSEKeepAlive is the interval at which a stream writes a comment line, so that proxies and relays keep it open. A stream
// frame is `id: <seq>`, `event: <type>` and `data: <JSON>`; the data is the response type of the endpoint (an event
// stream's frames carry ServerEvent whose data is typed by EventPayloads).
const SSEKeepAlive = 15 * time.Second

// Page is one page of a list. Next is the opaque cursor to send back as `cursor` for the page after this one; it is empty
// on the last page. Items are ordered as the endpoint says (newest first for histories) and the order is stable between
// pages.
type Page[T any] struct {
	Items []T    `json:"items"`
	Next  string `json:"next,omitempty"`
}

// PageQuery is the query of every list: the cursor of the page wanted and its size.
type PageQuery struct {
	// Cursor is the Next of the previous page; empty for the first.
	Cursor string `json:"cursor,omitempty"`
	// Limit is the number of items, DefaultPageSize when absent, at most MaxPageSize.
	Limit int `json:"limit,omitempty"`
}
