import { execFileSync, spawn } from "child_process";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { chromium } from "playwright";
import {
  dumpContainerLogs,
  startDrawdbContainer,
  stopDrawdbContainer,
} from "../helpers/containers";
import { closeMcpClient, listTools } from "../helpers/mcp";

interface PersistedState {
  containerId: string;
  guiUrl: string;
  mcpUrl: string;
  browserWsEndpoint: string;
  /** Chrome DevTools Protocol endpoint — how specs reach the KEEPER's page. */
  browserCdpEndpoint: string;
  browserServerPid: number | null;
  keeperPid: number | null;
}

const STATE_FILE = path.join(os.tmpdir(), "drawdb-e2e-state.json");
const KEEPER_LOG_FILE = path.join(os.tmpdir(), "drawdb-e2e-keeper.log");
const KEEPER_SCRIPT = path.resolve(__dirname, "browser-keeper.js");
const MCP_READY_TIMEOUT_MS = 60_000;
const MCP_POLL_INTERVAL_MS = 1_000;
const KEEPER_READY_TIMEOUT_MS = 60_000;
const KEEPER_READY_TOKEN = "KEEPER_READY";
const CDP_PROBE_TIMEOUT_MS = 20_000;
const CDP_PROBE_INTERVAL_MS = 500;

/**
 * Poll `tools/list` until the container's MCP server answers.
 *
 * EACH ATTEMPT USES ITS OWN SHORT-LIVED CLIENT, closed in the `finally`. This
 * process is not a test worker — it never runs a spec, and Jest gives it no
 * teardown that shares `helpers/mcp.ts`'s module state — so a session left open
 * here would be a socket nothing could ever close. `helpers/mcp.ts` reconnects
 * on demand, so opening and closing per attempt costs one handshake.
 */
async function waitForMcpReady(): Promise<void> {
  const deadline = Date.now() + MCP_READY_TIMEOUT_MS;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      await listTools();
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, MCP_POLL_INTERVAL_MS));
    } finally {
      await closeMcpClient();
    }
  }
  const cause = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`MCP server did not become ready within ${MCP_READY_TIMEOUT_MS}ms: ${cause}`);
}

/**
 * Reserve an ephemeral TCP port and hand back the number.
 *
 * Chromium's `--remote-debugging-port` needs a CONCRETE port: with `0` it picks
 * one and writes it to a `DevToolsActivePort` file inside a user-data-dir this
 * setup never learns the path of. Asking the OS for a free port and releasing it
 * immediately is the standard workaround. The gap between release and Chromium's
 * bind is a theoretical race that nothing else on a test machine is trying to win.
 */
async function reserveFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("failed to reserve a free port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

/**
 * The pid actually listening on `port`, or `null` when it cannot be determined.
 *
 * `lsof` is the only portable-enough way to ask this, and it is not guaranteed
 * to exist (slim CI images drop it), so "cannot tell" is a first-class answer
 * rather than a failure.
 */
function listeningPid(port: number): number | null {
  try {
    const out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    }).trim();
    const first = out.split(/\s+/)[0];
    const pid = Number.parseInt(first, 10);
    return Number.isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

/**
 * Prove the CDP endpoint is up, and — where the platform allows — that it is
 * the browser we just launched.
 *
 * Two failures hide behind an unprobed endpoint, and neither is obvious later:
 *
 *  - **The bind failed.** Chromium logs to a file nobody reads and carries on
 *    without a debugging port. Specs then die on an opaque `connectOverCDP`
 *    timeout minutes into the run. The retry loop below catches this.
 *  - **It is somebody else's browser.** `reserveFreePort` asks the OS for a
 *    free port and releases it; something else can win it in the gap before
 *    Chromium binds. Specs would then attach to a stranger's tabs, find no GUI
 *    page, and fail in a way that points nowhere near the cause.
 *
 * IDENTITY IS CHECKED BY PID, not by anything `/json/version` says. An earlier
 * version compared the advertised `webSocketDebuggerUrl` against the port we
 * asked for — which is a tautology: every responder advertises its OWN port, so
 * a foreign Chrome passes trivially. `lsof` tells us which process is actually
 * listening, and `chromium.launchServer` binds the debugging port in the very
 * process `server.process()` returns (verified), so the two must match.
 *
 * When `lsof` is unavailable the identity claim is DROPPED, loudly, and only
 * the bind check stands. Better an honest gap than a check that always passes.
 */
async function probeCdpEndpoint(
  endpoint: string,
  port: number,
  expectedPid: number | null,
): Promise<void> {
  const url = `${endpoint}/json/version`;
  const deadline = Date.now() + CDP_PROBE_TIMEOUT_MS;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const info = (await response.json()) as { Browser?: string };
      const browser = info.Browser ?? "<unknown>";

      if (expectedPid === null) {
        process.stderr.write(
          `[e2e] CDP endpoint answering (${browser}); identity NOT verified (no pid for the browser server)\n`,
        );
        return;
      }
      const actualPid = listeningPid(port);
      if (actualPid === null) {
        process.stderr.write(
          `[e2e] CDP endpoint answering (${browser}); identity NOT verified (lsof unavailable)\n`,
        );
        return;
      }
      if (actualPid !== expectedPid) {
        throw new Error(
          `CDP endpoint ${endpoint} is NOT the browser we launched: port ${port} is held by pid ${actualPid}, but our browser server is pid ${expectedPid} (it reports ${browser}). Another process won the port between reserving it and Chromium binding it.`,
        );
      }
      process.stderr.write(`[e2e] CDP endpoint verified: ${browser} (pid ${actualPid})\n`);
      return;
    } catch (err) {
      // An identity mismatch is terminal — retrying cannot turn a foreign
      // browser into ours. Only "not listening yet" is worth waiting on.
      if (err instanceof Error && err.message.includes("NOT the browser we launched")) throw err;
      lastErr = err;
      await new Promise((r) => setTimeout(r, CDP_PROBE_INTERVAL_MS));
    }
  }
  const cause = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(
    `CDP endpoint ${endpoint} never answered within ${CDP_PROBE_TIMEOUT_MS}ms — Chromium's --remote-debugging-port bind probably failed. Underlying error: ${cause}`,
  );
}

interface KeeperHandle {
  pid: number;
}

async function spawnBrowserKeeper(wsEndpoint: string, guiUrl: string): Promise<KeeperHandle> {
  const logFd = fs.openSync(KEEPER_LOG_FILE, "w");
  const child = spawn(process.execPath, [KEEPER_SCRIPT], {
    detached: true,
    stdio: ["ignore", "pipe", logFd],
    env: {
      ...process.env,
      BROWSER_WS_ENDPOINT: wsEndpoint,
      GUI_URL: guiUrl,
      READY_TOKEN: KEEPER_READY_TOKEN,
    },
  });

  if (child.pid === undefined) {
    fs.closeSync(logFd);
    throw new Error("failed to spawn browser keeper (no pid)");
  }

  const pid = child.pid;
  let buffered = "";
  let resolved = false;
  let exited = false;
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;

  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      reject(
        new Error(
          `browser keeper did not signal ready within ${KEEPER_READY_TIMEOUT_MS}ms. Log: ${KEEPER_LOG_FILE}`,
        ),
      );
    }, KEEPER_READY_TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf-8");
      if (buffered.includes(KEEPER_READY_TOKEN)) {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        resolve();
      }
    });

    child.on("exit", (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      reject(
        new Error(
          `browser keeper exited before ready (code=${code} signal=${signal}). Log: ${KEEPER_LOG_FILE}`,
        ),
      );
    });

    child.on("error", (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      reject(err);
    });
  });

  try {
    await ready;
  } catch (err) {
    try {
      fs.closeSync(logFd);
    } catch {}
    if (!exited) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    throw err;
  }

  child.stdout?.removeAllListeners("data");
  child.removeAllListeners("exit");
  child.removeAllListeners("error");
  child.unref();
  child.stdout?.destroy();
  try {
    fs.closeSync(logFd);
  } catch {}

  void exitInfo;

  return { pid };
}

export default async function globalSetup(): Promise<void> {
  process.stderr.write("[e2e] starting drawdb container...\n");
  const running = await startDrawdbContainer();
  process.stderr.write(`[e2e] container started: gui=${running.guiUrl} mcp=${running.mcpUrl}\n`);

  process.env.MCP_URL = running.mcpUrl;
  process.env.GUI_URL = running.guiUrl;

  let browserServerPid: number | null = null;
  // No `= null` on these two: unlike the pids below, the catch block never
  // reads them, so an initialiser would be dead (eslint no-useless-assignment).
  let wsEndpoint: string;
  let cdpEndpoint: string;
  let keeperPid: number | null = null;

  try {
    process.stderr.write("[e2e] waiting for MCP server to respond...\n");
    await waitForMcpReady();

    process.stderr.write("[e2e] launching browser server...\n");
    // `--remote-debugging-port` is what lets a SPEC reach the keeper's page.
    // Playwright's own `connect(wsEndpoint)` cannot: a second client gets its
    // own isolated view and sees zero contexts, so it could only ever open a
    // NEW page — which would kick the keeper (close code 4005) and break every
    // spec after it. CDP exposes the browser's real targets, so the spec drives
    // the page the keeper is already holding. See helpers/keeper.ts.
    const cdpPort = await reserveFreePort();
    const server = await chromium.launchServer({
      headless: true,
      args: [`--remote-debugging-port=${cdpPort}`],
    });
    wsEndpoint = server.wsEndpoint();
    cdpEndpoint = `http://127.0.0.1:${cdpPort}`;
    const child = server.process();
    browserServerPid = child ? (child.pid ?? null) : null;

    // Fail HERE, with a message that names the cause, rather than 90 seconds
    // later inside a spec's `connectOverCDP` timeout.
    process.stderr.write("[e2e] probing CDP endpoint...\n");
    await probeCdpEndpoint(cdpEndpoint, cdpPort, browserServerPid);

    process.stderr.write("[e2e] spawning browser keeper to hold GUI page open...\n");
    const keeper = await spawnBrowserKeeper(wsEndpoint, running.guiUrl);
    keeperPid = keeper.pid;
    process.stderr.write(`[e2e] browser keeper ready (pid=${keeperPid})\n`);

    // Read by `helpers/keeper.ts` in the test workers, the same way `MCP_URL`
    // and `GUI_URL` above are read by `helpers/mcp.ts`.
    process.env.BROWSER_CDP_ENDPOINT = cdpEndpoint;

    const state: PersistedState = {
      containerId: running.container.getId(),
      guiUrl: running.guiUrl,
      mcpUrl: running.mcpUrl,
      browserWsEndpoint: wsEndpoint,
      browserCdpEndpoint: cdpEndpoint,
      browserServerPid,
      keeperPid,
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
    process.stderr.write(`[e2e] setup complete; state at ${STATE_FILE}\n`);
  } catch (err) {
    process.stderr.write(
      `[e2e] global setup failed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    if (keeperPid !== null) {
      try {
        process.kill(keeperPid, "SIGTERM");
      } catch {}
    }
    if (browserServerPid !== null) {
      try {
        process.kill(browserServerPid, "SIGTERM");
      } catch {}
    }
    await dumpContainerLogs(running.container);
    await stopDrawdbContainer(running.container);
    throw err;
  }
}
