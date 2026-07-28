import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

interface PersistedState {
  containerId: string;
  guiUrl: string;
  mcpUrl: string;
  browserWsEndpoint: string;
  browserCdpEndpoint?: string;
  browserServerPid: number | null;
  keeperPid: number | null;
}

const STATE_FILE = path.join(os.tmpdir(), "drawdb-e2e-state.json");

function readState(): PersistedState | null {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      return null;
    }
    const raw = fs.readFileSync(STATE_FILE, "utf-8");
    return JSON.parse(raw) as PersistedState;
  } catch (err) {
    process.stderr.write(
      `[e2e] failed to read state file (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return null;
  }
}

/**
 * Is `pid` still the process we started, or has the OS recycled the number?
 *
 * `process.kill(pid, 0)` only answers "something with this pid exists", which is
 * exactly the wrong question before a SIGKILL: our child may have exited and an
 * unrelated process inherited the number, and we would then kill a stranger.
 * Matching the command line closes that: both processes we track are
 * `node .../browser-keeper.js` and the Playwright browser server, and neither
 * name occurs by accident.
 */
function isStillOurs(pid: number, marker: string): boolean {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    });
    return command.includes(marker);
  } catch {
    // `ps` exits non-zero when the pid is gone — which is the answer we want.
    return false;
  }
}

async function killProcess(pid: number | null, label: string, marker: string): Promise<void> {
  if (pid === null) return;
  try {
    if (!isStillOurs(pid, marker)) {
      process.stderr.write(`[e2e] ${label} (pid ${pid}) is already gone; nothing to kill\n`);
      return;
    }
    process.kill(pid, "SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    // Re-verify BEFORE escalating: between the SIGTERM and now the process may
    // have exited and its pid been reused, and SIGKILL is unrecoverable.
    if (isStillOurs(pid, marker)) {
      process.kill(pid, "SIGKILL");
    }
  } catch (err) {
    process.stderr.write(
      `[e2e] ${label} kill failed (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

function stopContainerById(containerId: string): void {
  try {
    execFileSync("docker", ["stop", containerId], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 30_000,
    });
  } catch (err) {
    process.stderr.write(
      `[e2e] docker stop failed (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
  try {
    execFileSync("docker", ["rm", "-f", containerId], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 30_000,
    });
  } catch (err) {
    process.stderr.write(
      `[e2e] docker rm failed (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

function deleteStateFile(): void {
  try {
    if (fs.existsSync(STATE_FILE)) {
      fs.unlinkSync(STATE_FILE);
    }
  } catch (err) {
    process.stderr.write(
      `[e2e] failed to delete state file (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

export default async function globalTeardown(): Promise<void> {
  const state = readState();
  if (!state) {
    process.stderr.write("[e2e] no state file found, nothing to tear down\n");
    return;
  }

  await killProcess(state.keeperPid, "browser keeper", "browser-keeper.js");
  await killProcess(state.browserServerPid, "browser server", "chrom");
  stopContainerById(state.containerId);
  deleteStateFile();
  process.stderr.write("[e2e] teardown complete\n");
}
