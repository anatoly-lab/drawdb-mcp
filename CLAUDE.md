# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DrawDB is a database entity relationship diagram editor with AI integration via Model Context Protocol (MCP). It's a Turborepo monorepo containing:

- **apps/gui**: React-based frontend (original DrawDB UI)
- **apps/backend**: NestJS MCP server that enables AI assistants to create/modify diagrams programmatically
- **packages/diagram-core**: framework-free domain layer (`@drawdb-mcp/diagram-core`) — entity zod schemas, the `DiagramState` shape, the pure `applyOp(state, op)` reducer, the datatype tables (`dbToTypes`) and the SQL/DBML codecs
- **packages/remote-control-contract**: shared ORPC contract (`@drawdb-mcp/remote-control-contract`) defining the remote-control wire protocol; it re-exports the entity schemas from diagram-core

**The backend owns the diagram.** `DiagramStateService` (`apps/backend/src/diagram-state/`) holds the authoritative `DiagramState`; MCP tools apply their ops to it and then _push_ the committed result to a connected GUI, and the GUI submits its own local edits back as ops. **Every tool therefore works with no browser attached** — the GUI is a synced view, not the store. The transport both ways is an ORPC WebSocket server (the `@orpc-ws/*` library family) at `/remote-control`.

**Tests:** `pnpm test` at the root runs every workspace unit suite (any workspace with a `test` script is picked up automatically) — today `packages/diagram-core` (vitest: the `applyOp` reducer, the SQL/DBML codecs and the `add*` guards' code/details contract), `apps/backend` (vitest, `apps/backend/test/`: the single-writer queue, store atomicity, session handshake and deps wiring of `DiagramStateService`, plus the remote-control server router and its error mapping) and `apps/gui` (vitest, `apps/gui/test/`: the framework-free half of `src/sync/` — op queue, echo suppression, the committed-collection chain and the handshake decision; there is deliberately no component/DOM suite, so the default `node` environment is enough). `.github/workflows/ci.yml` runs build + lint + type-check + those unit tests on every push/PR. There **is** an end-to-end suite (added in v1.3.0) at `tests/e2e/` (Jest, package `@drawdb-mcp/e2e`) with 10 specs that drive the MCP tools against a fully-running Docker stack: `tables`, `fields`, `relationships`, `areas`, `notes`, `enums`, `types`, `diagram`, `export-import`, `sync`.

`sync.e2e-spec.ts` is the one that asserts the phase-3/chunk-6 architecture end to end: a UI edit reaching the backend (`submitOp`), an MCP write reaching the attached GUI (the **push channel** — nothing else in the suite would notice if it broke, since every other spec reads the backend back), a tool succeeding with the GUI navigated away, the returning GUI adopting the backend's state, the **A-strict read-only** state (banner up, write controls dead, both undone on reconnect) and **concurrent MCP writes** keeping the index ids of areas/notes in step. It drives the page the **browser keeper** is already holding (`tests/e2e/helpers/keeper.ts`, over CDP) — never open a second GUI page in a spec, it kicks the keeper with close code 4005 and every spec after it runs blind.

Two fault-injection details from that spec are worth knowing before writing a similar one: dropping the remote-control socket is done with `interceptRemoteControlSocket` (Playwright `routeWebSocket` in the middle), because Chromium's offline emulation does **not** close an established WebSocket; and a spec that disconnects on purpose must call `setKeeperHealSuppressed` so the keeper's self-heal does not reload the page mid-assertion. Both helpers document their traps — in particular, the page must be put back on a **direct** socket by reloading it after the intercepting CDP connection has detached, or the backend keeps pushing into a ghost connection and the next MCP tool call blocks for its full 30s timeout.

**The MCP harness.** `helpers/mcp.ts` holds one `@modelcontextprotocol/sdk` `Client` per Jest worker as a lazy module singleton — `callTool`/`listTools` are `async` and every call site must `await`. It replaced a per-call `npx @modelcontextprotocol/inspector` shell-out (~4.5s a call → ~5ms); the saving is all client-side (no subprocess, no per-call `initialize`), NOT server-side session reuse — `@rekog/mcp-nest` runs in its default `statelessMode`, so the backend builds a fresh `McpServer` per POST and issues no session id. `setup/mcp-client-lifecycle.ts` (wired via `setupFilesAfterEnv`, because `globalTeardown` runs in another process and cannot see the worker's client) closes it in a root `afterAll`; Jest's per-file module registry means roughly one client per spec file. The trap: root-level `afterAll` hooks run in declaration order, so a **tool call from a spec's own root `afterAll` runs after that close** — it still works, the module reconnects, but it leaks a client. Put tool-calling cleanup in a nested `describe`'s hook. `tests/e2e/eslint.config.mjs` turns on type-aware `no-floating-promises`/`no-misused-promises` for exactly this shape of mistake.

Run it against a locally-built image:

```bash
docker build -t drawdb-mcp:local .
DRAWDB_E2E_IMAGE=drawdb-mcp:local pnpm test:e2e:ci   # or pnpm test:e2e
```

It needs the Docker image and Playwright chromium (`pnpm --filter @drawdb-mcp/e2e exec playwright install chromium --with-deps`). CI (`.github/workflows/e2e.yml`) builds `drawdb-mcp:e2e-<sha>` and runs `pnpm test:e2e:ci`. The e2e suite is the real acceptance gate for any change touching the MCP layer or entity contexts — build/lint/type-check alone miss MCP-layer runtime failures. For quick spot-checks, exercise the apps through the MCP Inspector or the GUI.

## Essential Commands

### Prerequisites

- Node.js **`^20.19.0 || >=22.22.0`** (the `engines` field in root and backend `package.json`; the floor comes from `require()`-of-ESM support)
- pnpm 8.15.0+

### Development

**Start both apps in parallel:**

```bash
pnpm dev
```

**Start individual apps:**

```bash
pnpm gui:dev        # GUI only → http://localhost:5173
pnpm backend:dev    # Backend only → http://localhost:3000
```

**Build / lint / format:**

```bash
pnpm build                  # Build both apps (Turborepo)
pnpm build --filter=gui     # Build GUI only
pnpm build --filter=backend # Build backend only
pnpm lint                   # Run linters for all apps
pnpm format                 # Format all code with Prettier
pnpm clean                  # Clean all build artifacts and node_modules
pnpm backend:inspector      # Launch MCP Inspector (HTTP mode; backend must already be running)
```

**Backend-specific commands** (run from `apps/backend/`):

```bash
npm run type-check             # tsc --noEmit
npm run inspector:http         # Run MCP inspector against the running HTTP server
npm run start:debug:http       # HTTP mode with debugger on port 9229
```

### Docker

**Run from GHCR:**

```bash
docker run --name drawdb-mcp -p 8080:80 -p 3000:3000 ghcr.io/anatoly-lab/drawdb-mcp:latest
# GUI: http://localhost:8080
# Remote-control WebSocket: ws://localhost:3000/remote-control
```

**Build locally:**

```bash
docker-compose up --build    # Use docker-compose.yml
# OR
docker build -t drawdb-mcp:local .
docker run -p 8080:80 -p 3000:3000 drawdb-mcp:local
```

### Connect Claude Code to the MCP Server

When backend is running locally:

```bash
claude mcp add --transport http drawdb-mcp http://127.0.0.1:3000
```

## Architecture

### Monorepo Structure

This is a **pnpm workspaces + Turborepo** monorepo (converted from standalone app in commit `768d638`).

**Key files:**

- `package.json` - Root package with workspace scripts
- `pnpm-workspace.yaml` - Defines `apps/*`, `packages/*`, and `tests/e2e` workspaces
- `turbo.json` - Turborepo pipeline configuration
- `apps/*/package.json` - Individual app dependencies and versions
- `packages/diagram-core/` - Domain package (tshy dual ESM/CJS build, vitest). Owns the entity schemas, `applyOp`, the datatype tables and the SQL/DBML codecs. **All three of the GUI, the backend and the contract package** depend on it via `workspace:*` — the backend most of all, since `DiagramStateService` and the read/export tools are little more than wiring around it
- `packages/remote-control-contract/` - Shared ORPC contract package (tshy dual ESM/CJS build); both apps depend on it via `workspace:*`

**Build pipeline:**

- Turborepo handles parallel builds, caching, and task orchestration
- `turbo run build` builds the contract package and both apps in dependency order
- Each app has independent dev servers but can run in parallel with `pnpm dev`
- `test` / `test:ci` declare `dependsOn: ["^build"]` (same as `type-check`): the backend's tests import `@drawdb-mcp/diagram-core` by package name, which resolves to its built `dist/`. diagram-core's own tests import `../src` and need nothing; the e2e suite has no workspace deps at all
- `turbo.json` is strict JSON — no comments. Put rationale here instead

### Frontend (apps/gui)

**Stack:**

- React 18 + Vite
- Tailwind CSS 4 + Semi UI components
- React Router for navigation
- Dexie.js (IndexedDB) for local storage
- Monaco Editor for SQL/code editing
- Lexical for rich text notes

**State Management:**

React Context API with multiple specialized contexts under `src/context/`. The main one is `DiagramContext` (tables, relationships); others manage areas, notes, enums, types, canvas, undo/redo, settings, save state, transform, and selection. Read the directory listing for the full set rather than relying on this file.

**Key directories:**

- `src/components/` - React components (Canvas, SidePanel, Header, etc.)
- `src/context/` - Context providers
- `src/hooks/` - Custom React hooks
- `src/remote-control/` - Remote-control integration, server -> client half (ORPC WebSocket client + the handler hooks that apply the backend's pushes)
- `src/sync/` - Remote-control integration, client -> server half, and the tab's whole relationship with the authoritative state: the `openDiagram` handshake (`handshake.js`), the op queue that submits every local edit (`opQueue.js`), the ADOPTION path that replaces the editor's document with the backend's, the `pullDiagram` repair, and the echo suppression that keeps server-pushed changes from bouncing back (`remoteOrigin.js`). Mostly framework-free and unit-tested; `SyncBridge.jsx` is the only React piece
- `src/pages/` - Route pages (Editor, LandingPage, Templates)
- `src/data/` - Data utilities and converters. `constants.js` and `datatypes.js` are now RE-EXPORT SHIMS over `@drawdb-mcp/diagram-core` (the GUI-only halves — Tailwind colour classes, UI enums, canvas metrics — still live in `constants.js`)
- `src/utils/` - Helper functions. The SQL/DBML codecs MOVED to diagram-core; what remains here is GUI-bound: `importSQL/` (SQL -> diagram), `exportAs/{mermaid,documentation}.js` (both format through i18n), validation, DOM/measurement helpers, and `diagramCore.js` (the core-deps wiring)

**Remote Control Integration:**

- Frontend connects to the backend's ORPC WebSocket at `/remote-control` using `@orpc-ws/react`
- Enabled when `VITE_REMOTE_CONTROL_ENABLED=true` (automatically set in Docker builds); `Workspace.jsx` then mounts `src/remote-control/RemoteControl.jsx`, which renders the library's `<OrpcWs>` component (client lifecycle: connect on mount, dispose on unmount)
- WebSocket URL resolution (`src/remote-control/ws.js`):
  - Uses `VITE_REMOTE_CONTROL_WS` env var if set (direct dev sets `ws://localhost:3000/remote-control` in `apps/gui/.env`, since the Vite dev server on `:5173` doesn't proxy the WebSocket)
  - Otherwise auto-detects from `window.location` — `ws://` (or `wss://` over HTTPS), same host, path `/remote-control`. Works wherever GUI and backend share a host, e.g. Docker behind nginx (`localhost:8080`)
- **Single Active Connection**: library default in authless mode. Only one GUI can control the diagram at a time; a new GUI connection kicks the previous one with close code **4005**, which moves the old client into the terminal `kicked` state (no further reconnects) and shows "AI Assistant disconnected - connection taken over by another tab/window"
- Commands are server→client ORPC procedures. `RemoteControlHandlers.jsx` composes nine per-entity handler hooks (`src/remote-control/handlers/use*Handlers.js`), each registering procedure implementations via `useServerHandler` (from `createServerHandlerHook`) that call the entity contexts (`DiagramContext`, `AreasContext`, `NotesContext`, etc.). These now apply **pushes of already-committed backend state**, not requests — the `add*` pushes carry the finished entity (`data: <entity>`), so there is no create-then-update round trip any more
- The client→server half lives in `src/sync/`: `openDiagram` on connect, `submitOp` per local edit, `pullDiagram` to repair. See "Remote-Control Call Flow" below
- Reconnection: library-managed (partysocket) exponential backoff from ~1s up to 30s, retries forever — there is no max-attempt cap. The only terminal state is `kicked`
- Push timeout: 30 seconds per call, enforced by an `AbortController` in the backend's `DrawDBClientService`. A push that times out or fails is logged and **swallowed** — the state is already committed
- Heartbeat: library-provided (server-driven, ~25s interval) — the GUI no longer sends its own pings

### Backend (apps/backend)

**Stack:**

- NestJS framework
- `@rekog/mcp-nest` - MCP server implementation
- `@orpc-ws/server-nestjs` - ORPC WebSocket server for the frontend connection
- Pino logger for structured logging

**Architecture:**

- **Entry Points:**
  - `src/main-http.ts` - HTTP mode (the only transport). Calls `app.enableShutdownHooks()` so the ORPC WS server can close GUI connections cleanly on shutdown
  - `bin/drawdb-mcp.js` - CLI wrapper (requires `dist/main-http`)
- **Core Modules:**
  - `src/app.module.ts` - Static root module (no more `forHttp()`/`forStdio()` factories). Registers `McpModule` (Streamable HTTP at `/`) and `OrpcWsModule.forRoot({ mode: "authless", ... , connection: { path: "/remote-control" } })`
  - `src/drawdb/` - DrawDB integration module — the **one-way push** onto a connected GUI
    - `drawdb-client.service.ts` - Facade over the typed ORPC server→client caller (`conn.client` for the single authless connection). Surface is `isConnected()` (logging/skip only) and `push<K>(command, params)`, typed off `clientContract`. `push` **never throws**: no GUI is a debug log, a failed call is a warning. `sendCommand` is private; the 22 typed per-command wrappers were deleted with the request path
    - `drawdb.types.ts` - Thin re-export shim over `@drawdb-mcp/remote-control-contract` types
  - `src/diagram-state/` - Backend-owned diagram state — the **source of truth**. Written by the MCP tools and by the GUI's `submitOp`, read by every read/export tool
    - `diagram-state.store.ts` - `DiagramStateStore` persistence seam (`load`/`save`, whole-snapshot semantics, single writer) + the `DIAGRAM_STATE_STORE` token. Swap point for Redis/Postgres in v2/v3
    - `in-memory-diagram-state.store.ts` - the default store; restart loss is an accepted trade-off for now
    - `diagram-state.service.ts` - `apply(op)` / `applyWithMeta(op)` / `getState()` / `replaceState(state)` / `openSession(candidate)` over `@drawdb-mcp/diagram-core`. All writes are serialised through one promise-chain queue (arrival order, no interleaving) and committed only **after** `store.save()` resolves, so state and store can never diverge. Reads are synchronous and bypass the queue on purpose. A monotonic `generation` counts committed writes; `sessionActive` decides adopt-vs-pull in `openSession`. Core deps: nanoid ids, origin pan (headless), `withTypeDefaults` for field size back-fill
  - `src/remote-control/` - the GUI→backend half of the socket
    - `server-router.ts` - thin ORPC glue implementing `serverContract` (`submitOp` / `openDiagram` / `pullDiagram`) over `DiagramStateService`, plus `toOrpcError` (a `DiagramCoreError` becomes `BAD_REQUEST` or `NOT_FOUND`; anything else is rethrown unchanged)
    - `error-logging.ts` - one `onError` interceptor for every server-hosted procedure. Must be registered as `interceptors`, not `rootInterceptors`
- **MCP Primitives:**
  - `src/mcp/primitives/essential/tools/*.tool.ts` - Individual MCP tools. To see the full set, list this directory — it's authoritative
  - `src/mcp/primitives/essential/index.ts` - Module exports with `McpPrimitivesDrawDBModule.forRoot()` and the `MCP_PRIMITIVES` registration array

**Transport:**

- **HTTP only**: NestJS HTTP server. MCP endpoint (Streamable HTTP) at root `/`, frontend ORPC WebSocket at `/remote-control`. Default `http://127.0.0.1:3000`. Logger writes to stdout.
- STDIO mode was **removed** (it never had a WebSocket attached, so every tool call failed). There is no `main-stdio.ts` and no `*:stdio` scripts.

**Remote-Control Call Flow (both directions):**

The socket carries two contracts in opposite directions and they are not symmetric. `clientContract` (server→client) is now a **push**: the backend telling a GUI what already happened. `serverContract` (client→server) is a **request**: the GUI asking the backend to apply something, or for the truth.

_An AI assistant writes (backend → GUI):_

1. The MCP tool applies its op(s) to `DiagramStateService` and **awaits the commit**. That is the write; it succeeded or it threw
2. The tool then calls `DrawDBClientService.push(command, materializedParams)` with the committed result. `add*` pushes carry the finished entity, so one push replaces the old create-then-update pair
3. No GUI connected → debug log, tool still succeeds. Push rejected/timed out → warning, tool still succeeds. **Nothing about the GUI can fail a tool call**
4. The matching GUI handler hook (`src/remote-control/handlers/`) applies the push to the entity contexts inside `runAsRemote`, so it is not echoed back as a local edit

_An AI assistant reads (no GUI involved at all):_ `get_diagram` / `get_table` are `getState()` plus a core selector; `export_sql` / `export_dbml` / `export_diagram` are `getState()` plus a core codec or `JSON.stringify`.

_A user edits in the GUI (GUI → backend):_

1. On connect, `SyncBridge` waits for the editor's own load to commit, then calls `openDiagram({ state })` — an OFFER plus a question
2. The backend answers `adopted` (it had no session; the offer is now the authoritative state) or `pull` (it already has one; here it is). `planHandshake` maps those to KEEP and **ADOPT**; anything else throws
3. On ADOPT the editor's document is replaced (`runAsRemote(writeDocument)`), **the undo/redo stacks are cleared** (their entries reference pre-adoption entities and index-addressed areas/notes), and the save state is marked dirty so IndexedDB catches up
4. Only then is the queue's transport installed. Every subsequent local edit is submitted as an op through `src/sync/opQueue.js` (FIFO, single-flight, `update*` ops coalesced, 120ms trailing debounce / 750ms ceiling)
5. If the backend REJECTS an op (`BAD_REQUEST` / `NOT_FOUND`), the queue clears its buffer and reports an application error; `SyncBridge` repairs by **pulling** (`pullDiagram` → adopt), coalesced to at most one repair per 2s. A failed repair is the only thing that toasts

Error model: no `{ success, error }` envelope in either direction. Success is promise resolution; failure is a thrown ORPC error.

### Remote-Control Contract (packages/remote-control-contract)

`@drawdb-mcp/remote-control-contract` is the single source of truth for the wire protocol:

- `src/index.ts` - `clientContract`: a **flat** ORPC router of 28 server→client procedures (flatness is required by the client-hosted-router mode; the procedure key IS the wire command name). Composed by spreading per-feature fragments from `src/client/*.contract.ts`
- `src/server/index.ts` - `serverContract`: the opposite direction, procedures the **backend** hosts and the GUI calls — `submitOp` (one `Op`, answers with the committed `generation`), `openDiagram` (offer + adopt/pull verdict), `pullDiagram` (read the authoritative state). Same flat-fragment composition, in `src/server/*.contract.ts`
- Five `clientContract` procedures are no longer invoked by anything now that the tools read the backend's own state: `getDiagram`, `getTable`, `exportSQL`, `exportDBML`, `importDBML` (`import_dbml` pushes the resulting `importDiagram` instead). The GUI still hosts them; they are kept as a compatibility surface rather than removed
- `src/schemas.ts` - Re-exports the entity schemas + inferred TS types from `@drawdb-mcp/diagram-core`, which owns them (including `opSchema`, so both directions of the socket draw from one module). Dependency direction: contract -> diagram-core, never the reverse
- Built with **tshy** (dual ESM/CJS) — run `pnpm build` after changing it so both apps pick up the new contract
- Six legacy read commands were deliberately dropped (nothing ever sent them): `getTables`, `getRelationships`, `getAreas`, `getNotes`, `getEnums`, `getTypes`

### Docker Deployment

**Multi-stage build:**

1. **Stage 1 (build)**: Build both apps with Turborepo
2. **Stage 2 (production)**: Nginx + Node.js + backend + frontend
   - Nginx serves frontend from `/usr/share/nginx/html`
   - Nginx proxies `/api/` and `/remote-control` to backend on port 3000
   - Backend runs Node.js MCP server on port 3000
   - Both processes started by `docker/start.sh` using dumb-init

**Files:** `Dockerfile` (node:20-alpine multi-stage), `docker-compose.yml`, `docker/nginx.conf` (WebSocket proxy), `docker/start.sh` (entrypoint).

**Ports:** `80` (Nginx → GUI + proxied backend) and `3000` (Backend → MCP HTTP + WebSocket).

## Key Implementation Details

### MCP Tool Pattern

Each tool is an injectable NestJS service with a method decorated with `@Tool()` (from `@rekog/mcp-nest`) and a Zod input schema. It injects `DiagramStateService` and, if it writes, `DrawDBClientService`. The body is always the same shape:

- **write**: `await diagramState.apply(op)` (or a short sequence of ops for the two-phase `add_table` / `add_area` / `add_note` / `add_enum` / `add_type`), then `await drawdbClient.push(wireCommand, materializedParams)`. **Never guard on `isConnected()`** — that guard is what made every tool require a browser
- **read**: `diagramState.getState()` plus a `@drawdb-mcp/diagram-core` selector (`selectTable`)
- **export**: `getState()` plus a core codec (`exportSQL`, `toDBML`) or `JSON.stringify`
- **import**: parse → `apply({ type: "importDiagram", ... })` → push the **resulting** `getState()` with `clearCurrent: true` (never the caller's payload: the import mints enum/type ids the two sides must share)

A `DiagramCoreError` from `apply` propagates out of the tool as-is; `@rekog/mcp-nest` surfaces its message, which is deliberately the same message the GUI handler used to throw. See `add-table.tool.ts` (two-phase add) and `import-dbml.tool.ts` (codec + import) for the canonical examples.

**Tool catalog** is defined by the directory `apps/backend/src/mcp/primitives/essential/tools/` (one file per tool). The **wire-command catalog** is the `clientContract` in `packages/remote-control-contract/src/index.ts`; the frontend implementations live in `apps/gui/src/remote-control/handlers/`. Read those rather than relying on a list here — they drift.

**Notes on a few non-obvious tools:**

- `export-sql` requires a specific database type. All six dialects (`postgresql`, `mysql`, `mariadb`, `sqlite`, `transactsql`, `oraclesql`) produce DDL — including their foreign keys — over MCP; `generic` returns an empty string by design (a generic diagram has no dialect to target).
- `export-dbml` / `import-dbml` work with any database type.
- `import-diagram` replaces the current diagram entirely.

### Diagram Data Model

Source of truth is `packages/diagram-core` (`src/schemas.ts` for the shapes, `src/data/datatypes.ts` for the per-database type metadata); the GUI holds the same entities in its React contexts. The shapes you'll most commonly touch:

- **Tables** and **Fields**: `packages/diagram-core/src/schemas.ts` plus the GUI's table components/contexts. Fields carry standard SQL constraint flags (`primary`, `unique`, `notNull`, `increment`, `default`, `comment`).
- **Relationships**: `cardinality` is one of `one_to_one`, `one_to_many`, `many_to_one`, plus `update`/`delete` constraints.
- **Areas / Notes**: positional with `x`, `y`, `width`, `height`. Notes use Lexical editor state for `content`.
- **Enums / Types**: PostgreSQL-only entities.

### Adding a New MCP Tool

1. If the mutation is new, it needs an **op** before it needs anything else:
   - Add the op to `packages/diagram-core/src/ops.ts` and its reducer under `src/apply/`, with tests
   - Add the matching push procedure to the feature fragment in `packages/remote-control-contract/src/client/*.contract.ts` (or a new fragment spread into `clientContract` in `src/index.ts` — the contract must stay flat)
   - Rebuild the packages (`pnpm build`) so both apps pick up the new op and contract
   - Implement the GUI handler in the matching `apps/gui/src/remote-control/handlers/use*Handlers.js` hook via `useServerHandler("yourCommand", ...)`, calling the relevant entity context
2. Create `apps/backend/src/mcp/primitives/essential/tools/your-tool.tool.ts`
3. Implement using the `@Tool()` decorator + Zod schema, following the write/read/export/import shape above — `DiagramStateService` first, `DrawDBClientService.push` second, no connection guard
4. Export from `apps/backend/src/mcp/primitives/essential/index.ts`
5. Add to the `MCP_PRIMITIVES` array in the same file
6. Cover it in `tests/e2e/specs/` — the e2e suite is the real acceptance gate for anything touching the MCP layer

### Environment Variables

**GUI:**

- `VITE_REMOTE_CONTROL_ENABLED` - Enable WebSocket connection to backend (auto-set in Docker)
- `VITE_REMOTE_CONTROL_WS` - Override WebSocket URL. If unset, the URL is derived from `window.location`
- `VITE_MCP_URL` - MCP endpoint URL shown in the header tag. If unset, derived from `VITE_REMOTE_CONTROL_WS` (same origin, http scheme); if neither is set the tag is hidden (no guessing of Docker port mappings)

**Backend:**

- `PORT` - HTTP server port (default: 3000)
- `HOST` - HTTP server host (default: 127.0.0.1)
- `MCP_SERVER_NAME` - MCP server name (default: `drawdb-mcp-server`, per `getServerName()` in `src/app.module.ts`)
- `MCP_SERVER_VERSION` - MCP server version (default: `0.1.0` — a literal, NOT read from `package.json`; `getServerVersion()` in `src/app.module.ts`)
- `LOG_LEVEL` - Logger level (default: info)

**CLI Arguments** (HTTP mode only):

```bash
node dist/main-http.js --port 3000 --host 127.0.0.1
```

`--port` and `--host` override their respective env vars.

### Testing WebSocket Communication

1. `pnpm backend:dev`
2. `pnpm gui:dev`
3. Open the browser — the GUI shows an "AI Assistant connected" toast and ControlPanel's "AI Connected" indicator turns on
4. Use MCP Inspector: `pnpm backend:inspector` (HTTP mode — it connects to the already-running backend at `http://127.0.0.1:3000/`, per `apps/backend/mcp-inspector-config.json`)

For step-through debugging: `npm run start:debug:http` in `apps/backend`, then attach IDE debugger to port 9229 and point the inspector/GUI at it as usual.

### Common Gotchas

- **WebSocket connection fails**: Check `VITE_REMOTE_CONTROL_ENABLED=true` and that the backend is running. Note this only stops the GUI from _seeing_ AI changes — the MCP tools keep working, because the state lives in the backend.
- **"The AI's change isn't on screen"**: the tool almost certainly succeeded. Look for `Push of <command> to the GUI failed` (warn) or `No GUI connected; skipping push` (debug) in the backend log, then reload the tab — the reconnect handshake adopts the authoritative state.
- **MCP tool pushes time out**: 30s per push (`requestTimeout` in `DrawDBClientService`), enforced with an `AbortController`. The tool still succeeds; only the mirror is late.
- **Undo history vanishes after a reconnect**: intended. Adoption clears the undo/redo stacks, because their entries reference entities (and, for areas/notes, array indices) of the document that was just replaced.
- **Multiple tabs/windows**: Only one GUI can be connected at a time (authless-mode default). Opening a new tab kicks the previous one (close code 4005) into a terminal `kicked` state — it will NOT auto-reconnect — with the toast "connection taken over by another tab/window". Close the new tab and refresh the old one to reconnect. The same rule bites the e2e suite: specs must drive the keeper's page, never open their own.
- **After updating versions**: hard refresh (Ctrl+Shift+R / Cmd+Shift+R) to clear cached frontend JS. Without it, the browser runs old code against a new backend and breaks in confusing ways.
- **Docker nginx**: runs as non-root user `nodejs:nodejs`, requires proper permissions on mounted volumes.
- **Build failures**: `pnpm clean && pnpm install` to reset.
- **Turborepo cache issues**: delete `.turbo/`.
- **Entity IDs**: Tables/fields/relationships/enums/types use `nanoid()` string IDs (enums/types since the port of upstream #710/#713; legacy diagrams get IDs back-filled on load/import via `ensureEnumIds`/`ensureTypeIds` from `@drawdb-mcp/diagram-core`). Areas/notes still use numeric array indices (0, 1, 2...) reassigned on every change (`.map((t, i) => ({ ...t, id: i }))`); their MCP handlers still do `parseInt(params.id, 10)`. Enum/type MCP handlers look up by string ID (`e.id === params.id`) - never parseInt those. `updateType`/`deleteType` in `TypesContext` keep a dual-mode shim (numeric = index, string = id) because `TypeField.jsx` still passes indices, same as upstream. The areas/notes index model remains the most common source of "ID not found" bugs.
- **An unknown id is an error, never a no-op**: all seven `update*` ops (and every `delete*`) refuse an id they cannot address, with `DiagramCoreError("NOT_FOUND")` — so an `update_*` tool cannot answer "updated successfully" having changed nothing. The five id-addressed ops gate on `hasField` (`updateField`) or `hasEntityWithId` (`updateTable`, `updateRelationship`, `updateEnum`, `updateType`) from `@drawdb-mcp/diagram-core`; `updateArea`/`updateNote` are index-addressed and reject through `findArea`/`findNote` instead. The GUI keeps the old tolerant no-op at its call sites, asking _inside_ its `set*` updater (a throw there kills the render — the editor has no ErrorBoundary). For those five id-addressed ops (and the four flat `delete*`) it asks the very same exported predicate, so the skip and the reducer's guard cannot drift apart; `updateArea`/`updateNote` instead inline `prev.some((a) => a.id === id)` over the NUMERIC id, because `findArea`/`findNote` are module-private and `parseInt` a string — equivalent in practice, but two predicates free to drift. `submitOp` still ships regardless, so a skip on a genuinely stale id costs a `pullDiagram` repair and the undo/redo stacks with it — except `updateType` with a `fields` payload, which ships a derived whole-collection SET instead of the op (a well-formed `importDiagram` merge the backend accepts), so that skip silently ships the unchanged array and costs no repair.
- **Error model**: commands don't return a `{success, error}` envelope — a failed command is a thrown/rejected ORPC error; request/response correlation is handled by the ORPC transport (no hand-rolled command IDs).
- **The DBML importer diverges from upstream drawdb, on purpose**: `packages/diagram-core/src/codecs/dbml/import.ts` reads the referential actions off the keys that match (upstream feeds `onDelete` into `updateConstraint` and vice versa — an involution, so it only shows on an ODD number of trips), splits the column type from its arguments (`{ type: "VARCHAR", size: 200 }`, never `"VARCHAR(200)"`, which is a key into no `dbToTypes` entry and no dropdown option), and reads `unique` off the column instead of inferring it from `pk`. It also coerces a numeric `default` to a string, lower-cases a referential action before re-casing it, carries a column `check` in both directions, numbers each table's indexes from its OWN zero (`@dbml/parse` counts them document-wide, so the second table with indexes used to get ids nothing in the GUI can address — `IndexDetails.jsx` matches `index.id === iid`, the array slot), and SKIPS what the domain cannot represent: a `<>` many-to-many ref and a COMPOSITE foreign key (`relationshipSchema` joins one column to one column, so keeping only `fieldNames[0]` would commit a weaker constraint under the source's name). Three of those used to fail the ENTIRE `import_dbml` at commit validation, not just the offending column. Four things worth knowing before changing any of it:
  - **Nothing is dropped in silence.** `fromDBML` returns `warnings: string[]` naming every ref it skipped (one sentence per reason, same shape as `describeDroppedRelationships`), and `import_dbml` prepends them to the `warnings` array it already returns — the reporting rule is stated once in `apps/backend/src/mcp/primitives/essential/tools/import-warnings.ts`. `warnings` is NOT diagram data: the tool destructures it off before building the op. The exporter has one drop of its own, `console.warn`ed: a `check` containing a BACKTICK, which DBML can neither delimit nor escape — emitting it ends the expression mid-token and makes the WHOLE document unparseable, so one column's constraint is traded for a file that re-imports at all.
  - **The round-trip tests hold the COMPOSITION, not every defect.** `toDBML -> fromDBML` must stay a byte-identical fixed point (`packages/diagram-core/test/codecs.test.ts` "round-trip stability", `tests/e2e/specs/export-import.e2e-spec.ts` "DBML round-trip stability") — that is what caught the swapped actions, the folded-in type arguments and the `pk`-inferred `unique`, each of which had passed a golden export test AND a parse test. A fixed point CANNOT see a SYMMETRIC loss: `check` was dropped by both halves at once, so the trip was stable and lossy together. What holds `check` is the explicit `f.check` comparison in the "preserves every field's…" test.
  - **The first trip normalises; from the second it is a fixed point.** Four known cases, each pinned by its own one-way test (`expect(once).not.toBe(source)`, then a second-trip fixed point): `@dbml/parse` lower-cases a boolean literal (`default: TRUE` -> `default: true`); several column `check:` settings collapse into one parenthesised AND-ed expression, because a drawdb field holds a single expression; the `Ref` NAME is discarded and re-synthesised as `fk_<startTable>_<startField>_<endTable>`, so a ref somebody called `authorship` is renamed on trip 1 even though the exporter wrote the name out; and a size the target dialect does not consider sized is parsed and stored but not re-emitted (`integer(11)` on PostgreSQL — the importer is dialect-blind by design, `fieldSize` gates on `isSized`/`hasPrecision`).
  - **Both round-trip fixtures have pre-adopted the name convention.** `roundTripDiagram` and `buildRoundTripSchema` both call their relationship `fk_posts_author_id_users`, which is exactly what the importer re-synthesises — so trip-1 byte identity depends on the fixture, and the rename above is invisible there. Rename it and the fixed-point test fails for a reason that is not a regression.
- **`export_sql` and the two relationship keys**: the SQL codecs are fed a diagram whose relationship list is called `references` by the GUI export menu and `relationships` by the backend's `DiagramState`. `exportSQL` reconciles the two ONCE, before it dispatches, via `withForeignKeys`/`foreignKeyList` in `packages/diagram-core/src/codecs/sql/shared.ts` — `references` wins wherever a caller provides it (including when it is an empty array, which means "no foreign keys"), otherwise `relationships` is used. Before that normalisation existed, the five non-postgres generators read `diagram.references` and nothing else (SQLite via `getInlineFK`), so `export_sql` over MCP threw for all of them; `postgresql` was the one dialect with its own fallback. Fixed — a new dialect generator should read `diagram.references` and let the entry point normalise, never re-implement the fallback. `toDBML` resolves the two keys through the same helper (it used to read `relationships` only, the mirror-image bug). `generic` still returns the empty string by design.

## Documentation

Additional docs in `docs/`:

- `CONTRIBUTING.md` - Contribution guide
- `DOCKER_BUILD.md` - Detailed Docker build instructions
- `GHCR_DEPLOYMENT.md` - GHCR tags and deployment options
- `REMOTE_CONTROL.md` - Remote-control protocol (ORPC over WebSocket) and integration details

## CI/CD and Deployment

### GitHub Actions

**Docker Image Publishing** (`.github/workflows/docker-publish.yml`):

- Triggers on version tags (`v*`)
- Builds multi-platform images (linux/amd64, linux/arm64)
- Publishes to `ghcr.io/anatoly-lab/drawdb-mcp`
- Creates tags: `latest`, `vX.Y.Z`, `vX.Y`, `vX`

**Release Process:**

1. Update version in `apps/backend/package.json`
2. Commit changes
3. Create git tag: `git tag -a v1.x.y -m "Release message"`
4. Push tag: `git push origin v1.x.y`
5. GitHub Actions builds and publishes the image

### Version Management

Versions live in their respective `package.json` files — read them rather than embedding numbers here:

- Backend: `apps/backend/package.json`
- GUI: `apps/gui/package.json`
- Workspace root: `package.json`

Backend is the version that ships in Docker images and gets tagged.

## Git Workflow

- Main branch: `main`
- Notable historical commits:
  - `768d638` - Converted to Turborepo monorepo with MCP server
  - `666ece2` - Merged upstream drawdb-io/drawdb main branch
  - `32e7811` - Enforced single active GUI connection with race condition handling
  - `a9bde62` - Added persistent AI connection indicator and WebSocket heartbeat
