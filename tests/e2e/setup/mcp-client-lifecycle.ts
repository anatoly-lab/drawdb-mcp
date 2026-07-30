import { closeMcpClient } from "../helpers/mcp";

/**
 * Close the worker's shared MCP client when a spec file is done with it.
 *
 * ## Why not `globalTeardown`
 *
 * The client is a lazy singleton inside `helpers/mcp.ts` (it has to be — Jest's
 * `globalSetup`/`globalTeardown` run in a DIFFERENT PROCESS from the workers,
 * so nothing they open can be reached from a spec, and nothing a spec opens can
 * be reached from them). `globalTeardown` therefore has no way to see, let
 * alone close, the session a worker is holding. `setupFilesAfterEnv` runs
 * INSIDE the worker, in the same module registry as the spec, which is the only
 * place that can.
 *
 * ## What this actually buys against THIS server — very little
 *
 * `@rekog/mcp-nest` defaults `streamableHttp.statelessMode: true` and
 * `apps/backend/src/app.module.ts` does not override it, so:
 *
 *  - The server answers GET `/` with **405** ("Method not allowed in stateless
 *    mode"). The SDK treats 405 as "no standalone SSE stream offered" and
 *    returns without opening one, so there is no long-lived GET holding Jest's
 *    event loop and nothing here to abort.
 *  - The server never issues an `Mcp-Session-Id`, so the DELETE in
 *    `closeMcpClient` is an unconditional no-op client-side, and there is no
 *    server-side session to drop anyway — a fresh `McpServer` and transport are
 *    built and torn down per POST.
 *
 * It is kept because it is CORRECT rather than because it is load-bearing: it
 * is the right teardown the day the backend turns on stateful mode (session ids,
 * a real GET/SSE stream, per-session server state), and costs one no-op call per
 * spec file until then.
 *
 * ## What does linger, and what this does NOT fix
 *
 * Node's global `fetch` (undici) keeps its HTTP sockets POOLED for a few seconds
 * after the last POST (measured ~3s on Node 22), and `transport.close()` does
 * not touch that pool. So a plain `pnpm test:e2e` may still print "Jest did not
 * exit one second after the test run completed" and then exit on its own a
 * moment later; `test:ci` sidesteps it entirely with `--forceExit`.
 *
 * ## Ordering
 *
 * MEASURED, not assumed: root-level `afterAll` hooks run in DECLARATION order,
 * and a setup file is evaluated before the spec, so this hook runs before any
 * root-level `afterAll` a spec declares — but after every hook declared inside a
 * `describe`, which is where the suite's tool-calling cleanup lives today
 * (`specs/export-import.e2e-spec.ts`). A spec that called a tool from a ROOT
 * `afterAll` would still work — `helpers/mcp.ts` reconnects on demand — it would
 * just open a second session for the process to drop on exit. Put tool-calling
 * cleanup in a nested `describe`'s hook.
 */
afterAll(async () => {
  await closeMcpClient();
});
