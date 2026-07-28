# Remote Control API for AI/LLM Integration

This document describes how the DrawDB backend and the DrawDB editor stay in sync over WebSocket, and how to extend the protocol.

## Who owns the diagram

**The backend does.** `DiagramStateService` (`apps/backend/src/diagram-state/`) holds one authoritative `DiagramState` and is the only thing allowed to mutate it. The GUI is a synced view of that state, not an independent copy of it.

That is what makes the server useful on its own: an MCP tool call applies its op to the backend and is finished. **No browser has to be open**, and no browser failure can fail a tool call.

```
AI Assistant (MCP client)
    ↓ MCP over HTTP
NestJS backend (apps/backend)
    ├─ DiagramStateService ── the authoritative DiagramState (single-writer queue)
    │      ↑ submitOp / openDiagram / pullDiagram     [ORPC, GUI → backend]
    │      ↓ addTable / updateField / ... (PUSH)      [ORPC, backend → GUI]
    └─ ORPC WebSocket server at /remote-control
           ↕
GUI (apps/gui)
    ├─ src/sync/          — handshake, op queue, adoption, repair
    └─ src/remote-control/handlers/ — applies incoming pushes to the entity contexts
           ↓
Entity contexts (DiagramContext, AreasContext, NotesContext, ...)
```

The transport is the [`@orpc-ws/*`](https://www.npmjs.com/org/orpc-ws) library family (v0.12.0), not a hand-rolled JSON protocol:

- The backend registers `OrpcWsModule.forRootAsync(...)` (from `@orpc-ws/server-nestjs`) in **authless** mode with the WebSocket path `/remote-control`, serving `serverContract` and holding a typed caller for `clientContract`.
- The shared package `@drawdb-mcp/remote-control-contract` is the single source of truth for both wire shapes, and it re-exports its entity schemas and its `Op` union from `@drawdb-mcp/diagram-core` so the wire and the domain cannot drift.
- The GUI mounts `apps/gui/src/remote-control/RemoteControl.jsx`, which renders `<OrpcWs>`, registers one handler per `clientContract` procedure, and mounts `<SyncBridge>` for the other direction.

Message framing, request/response correlation, heartbeat, and reconnect are all owned by the library — there are no raw wire frames to construct by hand.

## The two directions are not symmetric

|          | `clientContract` (backend → GUI)    | `serverContract` (GUI → backend)                      |
| -------- | ----------------------------------- | ----------------------------------------------------- |
| Meaning  | a **push**: "this already happened" | a **request**: "apply this" / "what is the truth"     |
| Sent by  | MCP tools, after committing         | `src/sync/` — the handshake, the op queue, the repair |
| Failure  | logged and swallowed                | surfaces to the caller; the queue resyncs             |
| Payloads | fully **materialized** entities     | ops and whole states                                  |

### Backend → GUI: the push

An MCP write tool does exactly two things:

1. `await diagramState.apply(op)` — this is the write. It either committed or it threw.
2. `await drawdbClient.push(command, materializedParams)` — mirror it onto a connected GUI.

`push` never throws. No GUI is a `debug` log; a rejected or timed-out call is a `warn`. The diagram is already committed and persisted, so failing the tool call would be a lie.

**Pushes carry materialized entities.** `add_table` used to send `addTable{data: null}` and follow up with `updateTable`, because only the GUI could mint ids. The backend mints them now, so a single `addTable{data: <finished table>}` replaces the pair — and both sides end up holding byte-identical entities rather than each deriving its own. The same applies to areas, notes, enums and types.

Read and export tools push nothing at all: `get_diagram`, `get_table`, `export_sql`, `export_dbml` and `export_diagram` are `getState()` plus a selector or a codec from `@drawdb-mcp/diagram-core`.

### GUI → backend: the handshake, the queue and the repair

**The handoff rule.** The backend is authoritative, but the GUI owns a diagram too (IndexedDB, restored on load) and may connect long after the backend booted. Exactly one has to win, and that is not a client decision — only the server knows whether it is already holding somebody's work. So `openDiagram` is one round trip that both OFFERS the client's diagram and ASKS:

- `adopted` — the server had no session; the offer became the authoritative state. **The tab keeps what it is showing.**
- `pull` — the server already had one; the offer was discarded (nothing written) and the authoritative state comes back with the verdict. **The tab adopts it.**

Adoption (`apps/gui/src/sync/SyncBridge.jsx`) replaces the editor's document inside `runAsRemote`, **clears the undo/redo stacks**, and marks the save state dirty so IndexedDB catches up. The stacks are cleared because every entry in them references entities of the document being replaced — ids that may be gone, and array indices (areas and notes are index-addressed) that certainly do not line up. Losing history across an adoption is a real cost; replaying an entry against the wrong entity is a worse one.

An unrecognised verdict **throws**. Both usable answers are named explicitly, so a third means the two sides disagree about the protocol, and neither fallback is safe to guess. The throw lands in the existing "handshake failed" path: no transport, no sync, a console warning — non-destructive.

**Op submission.** Once the handshake settles, the transport is installed and every local edit is submitted as an `Op` through `apps/gui/src/sync/opQueue.js`:

- FIFO and single-flight, so `deleteTable` cannot overtake `addTable`.
- The seven `update*` ops COALESCE by op type + entity, so dragging a table does not flood the socket. Non-coalescable ops flush immediately.
- 120 ms trailing debounce with a 750 ms ceiling.
- Ops submitted with no transport are dropped silently — a disconnected tab does not sync, and replaying stale ops minutes later would be worse.
- Echo suppression: a push being applied marks the contexts as remote-originated (`remoteOrigin.js`), so the backend's own change is not submitted straight back.

**The repair.** If the backend rejects an op (`BAD_REQUEST` / `NOT_FOUND`) the queue clears its buffer — everything behind a rejected op was computed against a state the backend does not have — and reports an application error. `SyncBridge` repairs by **pulling**: `pullDiagram` → adopt → record the generation. Repairs are coalesced to at most one per 2 s, and because a pull reads the authoritative state at fire time, one repair covers a whole burst. Only a failed repair raises a toast.

Transport errors are not repaired: the socket is going away, and the reconnect handshake resyncs anyway.

**No divergence watchdog.** A periodic "does my generation still match the server's" poll was considered and deliberately skipped. The two windows in which a tab can be wrong are already covered — a rejected op pulls, and any reconnect re-runs the handshake — so a watchdog would be a second always-on mechanism guarding a gap nobody has observed. Revisit if divergence is ever seen in the wild.

## Setup

1. **Enable remote control** in the GUI's `.env`:

```bash
VITE_REMOTE_CONTROL_ENABLED=true
# Optional override; if unset the URL is derived from window.location
# (ws:// or wss://, same host, path /remote-control)
VITE_REMOTE_CONTROL_WS=ws://localhost:3000/remote-control
# Optional: MCP endpoint URL shown in the header tag; if unset it is
# derived from VITE_REMOTE_CONTROL_WS (same origin, http scheme), and if
# neither is set the tag is hidden (the published MCP port cannot be
# guessed reliably from the browser)
VITE_MCP_URL=http://localhost:3000
```

2. **Start the backend** (`pnpm backend:dev`) — it exposes the WebSocket at `ws://127.0.0.1:3000/remote-control` and the MCP endpoint at `http://127.0.0.1:3000/`. MCP tools work from this point on, browser or no browser.

3. **Open the editor** — it connects automatically and shows an "AI Assistant connected" toast; ControlPanel displays a persistent "AI Connected" indicator.

## Connection Semantics

- **Authless, single active connection**: every WebSocket upgrade is accepted, but only one GUI holds the connection at a time (the library's authless-mode default). When a new GUI connects, the previous socket is closed with close code **4005** (session replaced). The old client maps this to a terminal `kicked` state — it stops reconnecting and shows "AI Assistant disconnected - connection taken over by another tab/window". Close the new tab and refresh the old one to reconnect.
- **Reconnect**: library-managed (partysocket) exponential backoff with jitter, from ~1s up to 30s, retrying indefinitely. There is no max-attempt cap; `kicked` is the only terminal state. Every successful reconnect re-runs the `openDiagram` handshake, so a tab that was away catches up automatically.
- **Heartbeat**: library-provided and server-driven (~25s interval). The GUI does not send application-level pings.
- **Shutdown**: the backend calls `enableShutdownHooks()` so a stopping server closes GUI connections cleanly (close code 4009) instead of dropping the TCP connection.
- **Push timeout**: 30 seconds per push, enforced on the backend by an `AbortController` in `DrawDBClientService` ("Command X timed out after 30000ms"). The abort propagates through ORPC to the GUI, cancelling the in-flight handler. The MCP tool that triggered the push is unaffected.

## Command Catalog

### Backend → GUI (`clientContract`)

The authoritative catalog is `clientContract` in `packages/remote-control-contract/src/index.ts`, composed from per-feature fragments in `src/client/*.contract.ts`:

| Feature       | Commands                                                      |
| ------------- | ------------------------------------------------------------- |
| Tables        | `addTable`, `updateTable`, `deleteTable`, `getTable`          |
| Fields        | `addField`, `updateField`, `deleteField`                      |
| Relationships | `addRelationship`, `updateRelationship`, `deleteRelationship` |
| Areas         | `addArea`, `updateArea`, `deleteArea`                         |
| Notes         | `addNote`, `updateNote`, `deleteNote`                         |
| Enums         | `addEnum`, `updateEnum`, `deleteEnum`                         |
| Types         | `addType`, `updateType`, `deleteType`                         |
| Diagram       | `setDatabase`, `getDiagram`, `importDiagram`                  |
| Export/Import | `exportSQL`, `exportDBML`, `importDBML`                       |

Five of these are **no longer invoked** now that the tools read the backend's own state: `getDiagram`, `getTable`, `exportSQL`, `exportDBML` and `importDBML` (`import_dbml` parses with the core codec and pushes the resulting `importDiagram`). The GUI still hosts them; they are kept as a compatibility surface rather than removed.

The legacy read commands `getTables`, `getRelationships`, `getAreas`, `getNotes`, `getEnums`, and `getTypes` were dropped when the protocol moved to ORPC (the GUI handled them, but nothing ever sent them).

Valid `setDatabase` values: `mysql`, `postgresql`, `transactsql`, `sqlite`, `mariadb`, `oraclesql`, `generic`.

### GUI → backend (`serverContract`)

Defined in `packages/remote-control-contract/src/server/*.contract.ts`, implemented in `apps/backend/src/remote-control/server-router.ts`:

| Command       | Input                   | Output                                                                     |
| ------------- | ----------------------- | -------------------------------------------------------------------------- |
| `submitOp`    | `{ op }` (a core `Op`)  | `{ generation }` — the commit counter AFTER this op                        |
| `openDiagram` | `{ state }` (the offer) | `{ mode: "adopted", generation }` or `{ mode: "pull", generation, state }` |
| `pullDiagram` | —                       | `{ generation, state }`                                                    |

`generation` is a monotonic commit counter, not a clock or a hash: it starts at 0 and rises by exactly one per committed write. A client that sees a value it did not expect knows it has drifted. `submitOp` deliberately does not echo the diagram — the submitter already knows what its own op did, and shipping a whole diagram per keystroke would dwarf the op.

Input/output shapes are defined by the zod schemas in the contract fragments and `packages/remote-control-contract/src/schemas.ts` — read those rather than a copy here.

## Error Model

There is no `{ success, data, error }` envelope in either direction. Under ORPC:

- **Success** is promise resolution — the handler's return value is the output.
- **Failure** is a thrown error, rejecting the caller's call with a typed ORPC error.

On the GUI → backend side, `toOrpcError` maps a `DiagramCoreError` to `BAD_REQUEST` (`VALIDATION` / `UNSUPPORTED`) or `NOT_FOUND`, carrying the original message so the client has something to act on. Anything else — a store failure, a genuine bug — is rethrown unchanged and reaches the GUI as an opaque `INTERNAL_SERVER_ERROR`, with the stack captured server-side by the interceptor in `apps/backend/src/remote-control/error-logging.ts`.

An MCP tool call surfaces the `DiagramCoreError` message directly; those messages are deliberately the ones the GUI handlers used to throw ("Table not found: ...", "Field not found", ...), so the tool-facing error surface did not change when the state moved.

## Data Shapes

Entity schemas live in `packages/diagram-core/src/schemas.ts` and are re-exported by the contract package (the backend's `drawdb.types.ts` re-exports the inferred types). The most commonly used shapes:

**Fields:**

```typescript
{
  id: string,              // Unique field ID (nanoid())
  name: string,            // Field name
  type: string,            // Data type (e.g., "INTEGER", "VARCHAR", "TEXT")
  primary: boolean,        // Is primary key
  unique: boolean,         // Has unique constraint
  notNull: boolean,        // Has NOT NULL constraint
  increment: boolean,      // Auto increment
  default: string,         // Default value
  check: string,           // Check constraint
  comment: string          // Field comment
}
```

**Cardinality** (relationships): `"one_to_one"`, `"one_to_many"`, `"many_to_one"`

**Update/delete constraints**: `"No action"`, `"Restrict"`, `"Cascade"`, `"Set null"`, `"Set default"`

**IDs**: tables, fields, relationships, enums and types use nanoid strings. Areas and notes still use **numeric array indices**, reassigned on every change — which is why a materialized `addArea`/`addNote` push must carry `data.id === collection.length`, and why the core rejects one that does not.

## Extending the Protocol

Adding a new mutation touches the domain first, then the wire, then both ends:

1. Add the op to `packages/diagram-core/src/ops.ts` and its reducer under `src/apply/`, with tests. This is where the behaviour lives; everything else is transport.
2. Add the push procedure to its feature fragment in `packages/remote-control-contract/src/client/*.contract.ts` (or a new fragment spread into `clientContract` — the contract must stay flat; nested sub-routers are rejected at construction).
3. Rebuild the packages (`pnpm build`).
4. Implement the GUI handler in the matching `apps/gui/src/remote-control/handlers/use*Handlers.js` hook via `useServerHandler("yourCommand", handler)`, delegating to the entity contexts.
5. Add the MCP tool: `apply` the op on `DiagramStateService`, then `push` the materialized result. No `isConnected()` guard.
6. Cover it in `tests/e2e/specs/`.

See the "Adding a New MCP Tool" recipe in the root `CLAUDE.md` for the full step-by-step, `apps/backend/src/mcp/primitives/essential/tools/add-table.tool.ts` for a canonical tool, and `apps/gui/src/remote-control/handlers/useTableHandlers.js` for a canonical handler.

## Performance Notes

- Ops are applied synchronously by a pure reducer; the backend's queue serialises them and commits only after the store accepts them.
- Undo/redo history is GUI-owned. The `addToHistory` flag rides the wire for parity but the domain keeps no history — and adoption clears the stacks outright.
- The GUI's op queue already throttles high-frequency edits (coalescing + debounce); large AI batches are bounded by the MCP client rather than by anything here.

## Security Considerations

- Only enable remote control in trusted environments — the connection is authless by design (one anonymous GUI at a time), and any connected GUI can submit ops against the authoritative diagram.
- The WebSocket endpoint should be secured (WSS in production); the GUI automatically uses `wss://` when served over HTTPS.
- Input validation happens on both sides via the shared zod schemas: the contract validates at the wire boundary and `applyOp` re-validates in the domain, deliberately — the service is also callable in-process.
- Rate limit commands to prevent abuse.
