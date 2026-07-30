import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CompatibilityCallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

/**
 * Ceiling for a single MCP request.
 *
 * Deliberately the same 30s the old subprocess harness allowed, and the same
 * 30s the backend gives a server->client push: a tool whose push is stuck on a
 * ghost GUI connection is the one realistic way a call takes that long, and a
 * shorter ceiling would turn that into a confusing timeout instead of the
 * (successful, late) answer it actually is.
 */
const REQUEST_TIMEOUT_MS = 30_000;
/** Ceiling for the initialize handshake — a fresh session, not a tool call. */
const CONNECT_TIMEOUT_MS = 30_000;

const CLIENT_INFO = { name: "drawdb-mcp-e2e", version: "1.0.0" };

interface McpSession {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

/**
 * THE SHARED CLIENT.
 *
 * This used to shell out to `npx @modelcontextprotocol/inspector` once per tool
 * call, which cost ~5s a call. WHERE THAT WENT — all of it CLIENT-SIDE: `npx`
 * resolution, a Node subprocess boot, the CLI's own `initialize` handshake and
 * its teardown, for every one of the 300-odd calls the suite makes. Almost all
 * of the suite's runtime was that, and keeping one connected client per worker
 * removes all of it.
 *
 * IT IS NOT SERVER-SIDE SESSION REUSE. `@rekog/mcp-nest` runs in stateless mode
 * here (its default; `apps/backend/src/app.module.ts` does not override it), so
 * the backend builds a fresh `McpServer` + request-scoped executor for every
 * POST and issues no `Mcp-Session-Id` at all. The only thing reused across calls
 * is this process's client object and undici's pooled socket.
 *
 * It is a LAZY MODULE SINGLETON rather than something the global setup hands
 * out because Jest's `globalSetup` runs in a DIFFERENT PROCESS from the test
 * workers: a client connected there could never be reached from a spec. What
 * the setup does share is `MCP_URL` (via the environment and the state file),
 * and that is all this needs — so the first call in a worker connects, and
 * every call after it reuses that client.
 *
 * Jest gives each test FILE its own module registry, so in practice this is one
 * client per spec file (ten for the suite), closed by the `afterAll` in
 * `setup/mcp-client-lifecycle.ts`. It is written to survive being closed and
 * used again anyway, so nothing depends on that detail.
 */
let session: Promise<McpSession> | null = null;

function getMcpUrl(): string {
  const url = process.env.MCP_URL;
  if (!url || url.length === 0) {
    throw new Error(
      "MCP_URL is not set. The e2e global setup must run before tests can call MCP tools.",
    );
  }
  return url;
}

/**
 * A readable cause for a transport failure.
 *
 * `fetch` rejects with a bare `TypeError: fetch failed` and hides the useful
 * half (ECONNREFUSED, and which address) in `cause` — which is exactly the
 * error the readiness probe hits while the container is still coming up, so it
 * is the one that most needs to say something.
 */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message !== err.message) {
    return `${err.message} (${cause.message})`;
  }
  return err.message;
}

async function connect(): Promise<McpSession> {
  const url = getMcpUrl();
  const client = new Client(CLIENT_INFO);
  const transport = new StreamableHTTPClientTransport(new URL(url));
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (err) {
    await client.close().catch(() => {});
    throw new Error(`Failed to connect to the MCP server at ${url}: ${describeError(err)}`, {
      cause: err,
    });
  }
  return { client, transport };
}

function getSession(): Promise<McpSession> {
  if (session === null) {
    // A FAILED connect must not be cached: the readiness probe retries against
    // a server that is still booting, and a memoised rejection would make every
    // later attempt fail with the first attempt's error.
    session = connect().catch((err: unknown) => {
      session = null;
      throw err;
    });
  }
  return session;
}

/**
 * Close the shared client, if one was ever opened.
 *
 * Called from an `afterAll` installed by `setup/mcp-client-lifecycle.ts` (see
 * that file for why there and not in `globalTeardown`), and by the readiness
 * probe in `setup/global-setup.ts` after each attempt. Idempotent, and leaves
 * the module able to open a fresh client on the next call.
 *
 * Against THIS server it is close to ceremony — see the lifecycle file: nothing
 * long-lived is open to abort and there is no server session to delete. It is
 * kept because it is the correct teardown, and would become load-bearing the day
 * the backend switches to stateful mode.
 */
export async function closeMcpClient(): Promise<void> {
  const pending = session;
  session = null;
  if (pending === null) return;
  let open: McpSession;
  try {
    open = await pending;
  } catch {
    // The connect never succeeded; there is nothing holding a socket.
    return;
  }
  // Best effort, in the order the protocol asks for: DELETE the session, then
  // close the transport. Both are near-no-ops against a stateless server — the
  // DELETE returns early because no `Mcp-Session-Id` was ever issued, and there
  // is no standalone SSE stream to abort because GET `/` answered 405 — but
  // this is the sequence a stateful server would need, so it stays.
  await open.transport.terminateSession().catch(() => {});
  await open.client.close().catch(() => {});
}

function unwrapTextPayload(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

/**
 * The tool result a spec sees.
 *
 * BEHAVIOURALLY UNCHANGED from the subprocess harness, on purpose. The inspector
 * CLI printed `JSON.stringify(await client.callTool(...))` and this function
 * parsed that back, so the SDK result it now takes directly is the very same
 * shape it always received, minus a pointless JSON round trip. Every spec's
 * `{ success: false, message }` assertion depends on the `isError` mapping here,
 * so the mapping itself is deliberately left alone.
 *
 * The parameter is `CompatibilityCallToolResult` — the union `Client.callTool`
 * actually returns — because it also covers the pre-2024-11 `{ toolResult }`
 * shape, which has no `content` at all. This server never sends it, but typing
 * it away would mean a cast.
 */
function extractResult(result: CompatibilityCallToolResult): unknown {
  let payload: unknown;
  if (Array.isArray(result.content) && result.content.length > 0) {
    // Read `text` structurally rather than narrowing on `type`: the old
    // harness looked only at the field, and every content block mcp-nest emits
    // for these tools is a text block anyway.
    const first = result.content[0] as { text?: unknown } | undefined;
    if (first && typeof first.text === "string") {
      payload = unwrapTextPayload(first.text);
    }
  }
  if (payload === undefined && result.structuredContent !== undefined) {
    payload = result.structuredContent;
  }
  if (payload === undefined) {
    return result;
  }
  if (result.isError) {
    if (payload && typeof payload === "object") {
      const payloadObj = payload as Record<string, unknown>;
      const message =
        typeof payloadObj.text === "string"
          ? payloadObj.text
          : typeof payloadObj.message === "string"
            ? payloadObj.message
            : JSON.stringify(payloadObj);
      // Spread FIRST: `success`/`message` are this harness's contract with every
      // spec's failure assertion and must win over anything the payload happens
      // to carry under the same keys.
      return { ...payloadObj, success: false, message };
    }
    return { success: false, message: String(payload) };
  }
  return payload;
}

/**
 * Drop `null`/`undefined` arguments instead of sending them.
 *
 * The subprocess harness did this because it had to serialise each argument
 * onto a command line; it is kept because the tools' zod schemas mark optional
 * fields optional, not nullable, so a spec that passes `undefined` for one must
 * keep meaning "omit it" rather than "send null and fail validation".
 */
function toolArguments(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * Call an MCP tool over the shared session.
 *
 * SAFE TO FIRE CONCURRENTLY. The SDK correlates responses by JSON-RPC id and
 * the Streamable HTTP transport POSTs each request independently, so several
 * calls may be in flight over one session at once — which is what
 * `specs/sync.e2e-spec.ts` relies on to put overlapping writes on the wire and
 * watch the backend's single-writer queue hold the line.
 *
 * A tool that FAILS does not reject: the MCP layer answers `isError`, and that
 * becomes `{ success: false, message }` (see `extractResult`). A rejection here
 * means the protocol itself failed — unknown tool, malformed arguments, dead
 * transport.
 *
 * LATENT HAZARD, inert today: `Client.callTool` validates against a per-tool
 * output-schema cache that `listTools()` fills, and throws `McpError` when a
 * tool DECLARES an `outputSchema` but the result carries neither
 * `structuredContent` nor `isError`
 * (`@modelcontextprotocol/sdk` 1.29.0, `dist/cjs/client/index.js:500-514`). No
 * tool in `apps/backend/src` declares one, so the cache is always empty. If one
 * ever does, `@rekog/mcp-nest` only attaches `structuredContent` for handlers
 * that return a PLAIN object — a handler returning its own `{ content: [...] }`
 * short-circuits that (`mcp-tools.handler.js:43-46`) and would make this
 * function REJECT instead of returning a result. Every spec here reads the
 * return value; none expects a throw.
 */
export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const { client } = await getSession();
  const result = await client.callTool({ name, arguments: toolArguments(args) }, undefined, {
    timeout: REQUEST_TIMEOUT_MS,
  });
  return extractResult(result);
}

export async function listTools(): Promise<Tool[]> {
  const { client } = await getSession();
  // No hand-rolled shape check: `listTools` parses the response through
  // `ListToolsResultSchema`, so a missing or non-array `tools` has already
  // rejected by the time this returns.
  const result = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
  return result.tools;
}
