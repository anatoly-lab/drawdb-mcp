import { Browser, Page, WebSocketRoute, chromium } from "playwright";

/**
 * Attach to the GUI page the browser keeper is holding open.
 *
 * ## Why CDP and not `chromium.connect`
 *
 * `setup/browser-keeper.js` owns the one GUI page for the whole run, in its own
 * process (Jest's `globalSetup` and the workers do not share a heap). A spec
 * that needs to READ or DRIVE that page therefore has to reach into a browser
 * somebody else opened.
 *
 * `chromium.connect(wsEndpoint)` cannot do it: a second Playwright client of the
 * same browser server gets an ISOLATED view — `browser.contexts()` is empty —
 * so its only option would be `newPage()`, and a second GUI connection kicks the
 * keeper with close code 4005 into the terminal `kicked` state. Every later spec
 * would then run against a GUI that never reconnects.
 *
 * `connectOverCDP` attaches to the browser's REAL targets, so the page returned
 * below is literally the keeper's. Closing the returned browser handle only
 * drops this CDP connection; the keeper and its page are untouched.
 *
 * ## Ownership rules for callers
 *
 * - Do NOT close the page or its context — the keeper owns both.
 * - DO `await detachFromKeeper(browser)` when finished.
 * - If you navigate the page away, navigate it BACK and wait for the GUI to
 *   reconnect before the spec ends, or you leave the suite without a GUI.
 */
const CDP_CONNECT_TIMEOUT_MS = 30_000;
/** How long to give the "Choose a database" modal to mount before deciding it is not coming. */
const MODAL_PROBE_TIMEOUT_MS = 5_000;
/** Ceiling for the reloads `interceptRemoteControlSocket` performs. */
const RELOAD_TIMEOUT_MS = 30_000;

export interface KeeperSession {
  browser: Browser;
  page: Page;
}

function getCdpEndpoint(): string {
  const endpoint = process.env.BROWSER_CDP_ENDPOINT;
  if (!endpoint || endpoint.length === 0) {
    throw new Error(
      "BROWSER_CDP_ENDPOINT is not set. The e2e global setup must run before a spec can attach to the browser keeper.",
    );
  }
  return endpoint;
}

export async function attachToKeeper(): Promise<KeeperSession> {
  const browser = await chromium.connectOverCDP(getCdpEndpoint(), {
    timeout: CDP_CONNECT_TIMEOUT_MS,
  });
  const open = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((candidate) => !candidate.isClosed());

  // PREFER THE PAGE ALREADY ON THE GUI. "First open page" is not good enough:
  // if a stray page (an about:blank left behind, a devtools tab) sorted first,
  // a caller re-homing the keeper would navigate THAT one to the editor — and a
  // second GUI connection kicks the real keeper with close code 4005, breaking
  // every spec that follows. Falling back to the first open page keeps the
  // "GUI is away" flow working, where by construction none is on the GUI.
  const guiUrl = getGuiUrl();
  const page = open.find((candidate) => candidate.url().startsWith(guiUrl)) ?? open[0];

  if (!page) {
    await browser.close().catch(() => {});
    throw new Error(
      "No open page found over CDP — the browser keeper is not holding the GUI. Check the keeper log (path is printed by the e2e global setup).",
    );
  }
  return { browser, page };
}

/**
 * Dismiss the editor's "Choose a database" modal if it is up.
 *
 * The GUI shows it whenever it loads with NO saved diagram in IndexedDB — i.e.
 * on a brand-new browser profile, which is exactly what the e2e run starts
 * with. It is a genuine modal: it intercepts pointer events, so every click a
 * spec makes times out until it is answered. Once answered the GUI saves a
 * diagram and later loads skip it, which is why this is best-effort rather than
 * required.
 *
 * PostgreSQL is chosen because it is the dialect the golden-file specs export
 * against; every spec that cares sets the database itself anyway.
 */
export async function dismissDatabasePicker(page: Page): Promise<void> {
  const dialog = page.locator('[role="dialog"]').first();
  try {
    // WAIT for it, do not just count. The modal mounts a tick or two after the
    // "AI Connected" tag appears, so a bare `count()` is a check-then-act race
    // that reads 0 and returns just before the dialog arrives — after which
    // every click in the spec is intercepted. A short bounded wait closes that
    // window; the timeout IS the "no modal here" answer, and is swallowed.
    await dialog.waitFor({ state: "visible", timeout: MODAL_PROBE_TIMEOUT_MS });
  } catch {
    return;
  }
  try {
    await dialog.getByText("PostgreSQL", { exact: true }).first().click({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Confirm" }).first().click({ timeout: 10_000 });
    await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  } catch (err) {
    process.stderr.write(
      `[e2e] database picker dismissal skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

/**
 * localStorage key the browser keeper polls before it heals a disconnected
 * page. Duplicated verbatim in `setup/browser-keeper.js` (plain CommonJS, own
 * process, no shared module) — change both.
 */
export const HEAL_SUPPRESSED_KEY = "drawdb-e2e-suppress-heal";

/**
 * Ask the keeper NOT to reload this page while it is disconnected.
 *
 * The keeper's self-heal (`setup/browser-keeper.js`) reloads any page that has
 * been showing "AI Disconnected" for a whole poll interval — insurance against
 * a keeper that silently lost its socket. That insurance FIGHTS a spec which
 * takes the connection down on purpose: the reload lands in the middle of the
 * spec's assertions, and while the page is offline it lands on a Chrome network
 * error page instead of the editor.
 *
 * So the disconnection specs turn it off for the few seconds they need, and
 * turn it back on in a `finally`. localStorage rather than a variable because
 * the two live in different processes, and rather than an env var because the
 * keeper reads it per poll — it has to be able to change mid-run.
 *
 * STORED AS AN EXPIRY TIMESTAMP, not a bare flag: if the process that set it
 * (`jest --forceExit`, or a worker that crashes between `set(true)` and the
 * `finally`'s `set(false)`) never gets to clear it, a boolean flag would
 * disarm the keeper's self-heal for the rest of the run — localStorage
 * survives reloads, so nothing else would ever unset it. A TTL self-disarms
 * instead: the value is `Date.now() + 60_000` when suppressing, and the
 * reader (`setup/browser-keeper.js`) only honors it while unexpired.
 *
 * Best-effort by construction: a page that is not on an origin with
 * localStorage (about:blank) simply cannot hold the flag, and the keeper
 * already refuses to heal a page that is not on the GUI.
 */
export async function setKeeperHealSuppressed(page: Page, suppressed: boolean): Promise<void> {
  await page.evaluate(
    ({ key, on, expiresAt }) => {
      // Structurally typed rather than reached through `window`: this package
      // compiles with the node lib only (it is a jest suite), so the DOM
      // globals do not exist at the type level even though this body runs in
      // the browser.
      const storage = (
        globalThis as unknown as {
          localStorage?: { setItem(k: string, v: string): void; removeItem(k: string): void };
        }
      ).localStorage;
      try {
        if (!storage) return;
        if (on) storage.setItem(key, String(expiresAt));
        else storage.removeItem(key);
      } catch {
        /* no storage on this origin */
      }
    },
    { key: HEAL_SUPPRESSED_KEY, on: suppressed, expiresAt: Date.now() + 60_000 },
  );
}

/** A handle on an intercepted remote-control socket. See `interceptRemoteControlSocket`. */
export interface SocketFault {
  /** Kill every live socket and refuse every reconnect until `heal()`. */
  break(): Promise<void>;
  /** Let the next reconnect attempt through. */
  heal(): void;
  /**
   * Stop intercepting. The page is only back on a DIRECT socket once the CDP
   * connection that installed the interception has detached AND the page has
   * been reloaded — see the note on ghost sockets below.
   */
  dispose(): Promise<void>;
}

/**
 * Put the keeper's remote-control socket behind a switch this process can flip
 * — so a spec can drop the connection for real and then give it back.
 *
 * ## Why not the two obvious ways
 *
 * KILLING THE BACKEND kills the container: `docker/start.sh` execs node as PID
 * 1 under dumb-init, so `pkill node` ends the run rather than the connection.
 *
 * EMULATING OFFLINE DOES NOT WORK, and this was measured rather than assumed:
 * with `BrowserContext.setOffline(true)` (and with a hand-rolled
 * `Network.emulateNetworkConditions` over CDP, same result) an ALREADY
 * ESTABLISHED WebSocket keeps carrying frames indefinitely. Chromium's offline
 * emulation gates new requests; it does not tear down live sockets. The GUI
 * would only notice minutes later, when the server-driven heartbeat starved.
 *
 * ## What this does instead
 *
 * `page.routeWebSocket` puts Playwright in the middle: while healthy the route
 * proxies to the real server (`connectToServer`), so the GUI has a genuine,
 * working remote-control connection; `break()` closes it and every reconnect
 * attempt after it, which is exactly what the GUI sees when the backend goes
 * away; `heal()` lets the next attempt through and the library's own backoff
 * does the rest.
 *
 * THE RELOAD IS REQUIRED, not incidental: the page's current socket was created
 * before the route existed and cannot be captured retroactively.
 *
 * SAFE TO WALK AWAY FROM. The interception belongs to the CDP connection that
 * installed it, and a page whose interceptor has disconnected falls back to
 * connecting directly — verified by reloading the keeper's page twice after
 * dropping the CDP client. So the worst case of a spec dying mid-fault is a GUI
 * that reconnects a second late, not one that never connects again.
 *
 * ## GHOST SOCKETS: RELOAD AFTER DETACHING, NOT BEFORE
 *
 * `page.unrouteAll()` does NOT retire an installed WebSocket route in
 * Playwright 1.61 (measured: the handler still fires for sockets opened after
 * the call). So a socket opened while still attached is a PROXIED socket, and
 * when the CDP connection then goes away the page-side half keeps believing it
 * is open while the backend's half stops being read. The backend, holding a
 * connection nobody answers, blocks the next server->client push for its whole
 * 30s timeout — which surfaces as an MCP tool call timing out several tests
 * later, with nothing pointing back here.
 *
 * The cure is ordering: `dispose()`, then DETACH, then re-attach and reload.
 * The reload's socket is created by a page whose interceptor is gone, so it is
 * direct, and it also unloads the ghost.
 *
 * The caller is expected to `dispose()` in a `finally`, to wait for the
 * connection itself (`waitForWsConnected`) after both this call and `heal()`,
 * and to do the post-detach reload described above.
 */
export async function interceptRemoteControlSocket(page: Page): Promise<SocketFault> {
  let blocked = false;
  // A SET, not a single slot: a page can hold more than one remote-control
  // socket at once in the window between a reconnect opening its replacement
  // and the old one's `close` event actually firing, and `break()`/`dispose()`
  // have to account for every socket the route has ever handed out, not just
  // whichever one happened to be assigned last.
  const live = new Set<WebSocketRoute>();

  await page.routeWebSocket(/remote-control/, (ws) => {
    if (blocked) {
      // Fire-and-forget, same as the `close` calls below: this handler is
      // synchronous on purpose, and a socket the fault has already blocked has
      // nothing worth reporting if its close races the page going away.
      void ws.close().catch(() => {});
      return;
    }
    const server = ws.connectToServer();
    live.add(ws);
    // Registering `onClose` turns OFF Playwright's default close-forwarding
    // between the two sides of the pair (see the `WebSocketRoute.onClose`
    // docs), so both directions are forwarded by hand below — functionally
    // identical to the default, but it is what lets `live` drop an entry the
    // moment either side actually closes, instead of only on our own
    // `break()`/`dispose()`.
    ws.onClose((code, reason) => {
      live.delete(ws);
      void server.close({ code, reason }).catch(() => {});
    });
    server.onClose((code, reason) => {
      live.delete(ws);
      void ws.close({ code, reason }).catch(() => {});
    });
  });
  await page.reload({ timeout: RELOAD_TIMEOUT_MS, waitUntil: "domcontentloaded" });

  return {
    async break() {
      blocked = true;
      const current = [...live];
      live.clear();
      await Promise.all(current.map((ws) => ws.close().catch(() => {})));
    },
    heal() {
      blocked = false;
    },
    async dispose() {
      // Unblock first, so whatever socket the page ends up holding until the
      // caller's post-detach reload is a working one.
      blocked = false;
      // Best-effort, and known not to be enough on its own — see "ghost
      // sockets" above. Deliberately does NOT reload: a reload from here would
      // just open one more proxied socket.
      await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    },
  };
}

/** Drop the CDP connection. The keeper's page stays open. */
export async function detachFromKeeper(browser: Browser): Promise<void> {
  try {
    await browser.close();
  } catch (err) {
    process.stderr.write(
      `[e2e] CDP detach failed (ignored): ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

export function getGuiUrl(): string {
  const url = process.env.GUI_URL;
  if (!url || url.length === 0) {
    throw new Error("GUI_URL is not set. The e2e global setup must run before tests use the GUI.");
  }
  return url;
}
