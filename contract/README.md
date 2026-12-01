# contract

The shapes of the agent API v2, shared by the agent, the dashboard and the MCP server.

- `types.ts` and `endpoints.ts` are **generated**. Never edit them. The source is the Go structs of
  `agent/internal/apitypes` (and the `model` and `store` types they reuse), with their comments.
- `types.ts` has an interface per type, the literal unions of the string constants, and `ServerEventData`
  (the data of each event of the stream).
- `endpoints.ts` is the table of every route: `endpoints['GET /v2/info']`, and `ResponseOf<'GET /v2/info'>`,
  `RequestOf`, `QueryOf`, `ParamsOf`, `pathOf` for typed clients. It also holds the transport conventions (idempotency,
  ETag, cursors, event stream).
- Change an API shape in Go, then `cd agent && go run ./cmd/gentypes`. `go run ./cmd/gentypes -check` fails when the
  files are stale, and so does a Go test of `cmd/gentypes`.
- `agent/` holds what a real agent answered to its read endpoints (golden files, one JSON file per request, and
  `index.json`, which says which request each file answers). `input/` is what the agent was given: a server file and a
  project file. `scripts/capture-contract.sh` writes them: it builds the agent, runs it against a stand-in for the Docker
  engine and for Caddy's admin API (`scripts/contract-engine.mjs`), deploys, and replaces what differs from run to run
  (times, ids, hashes, paths, ports). Running it again must change nothing; CI fails when it does. Never edit these files by
  hand.
- The dashboard's `pnpm run test:contract` (`dashboard/tests/contract`) checks every capture against the generated types:
  each field the type requires is there, the capture has no field the type does not know, a list is `[]` and never `null`,
  an enum holds one of its values. It also fails when a read endpoint that is not a stream has no capture.
