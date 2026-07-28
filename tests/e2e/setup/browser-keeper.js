"use strict";

/**
 * Holds ONE GUI page open for the whole run.
 *
 * WHY A SEPARATE PROCESS: Jest's `globalSetup` and the test workers do not
 * share a heap, so a page opened in setup cannot be handed to a spec. The
 * keeper owns the page; specs that need to drive it ATTACH OVER CDP
 * (`helpers/keeper.ts`) rather than opening one of their own — a second GUI
 * connection would kick this one with close code 4005 and poison every spec
 * that follows.
 *
 * SELF-HEAL: if the page ever loses the remote-control connection, it reloads
 * itself. Purely defensive — nothing in the suite is supposed to open a second
 * GUI — but a keeper that has silently lost its socket turns every later spec
 * into a confusing timeout, and one reload costs nothing.
 */

const { chromium } = require("playwright");

const wsEndpoint = process.env.BROWSER_WS_ENDPOINT;
const guiUrl = process.env.GUI_URL;
const readyToken = process.env.READY_TOKEN || "KEEPER_READY";

/** How often to check whether the page still holds the remote-control socket. */
const HEAL_POLL_MS = 5000;

/**
 * localStorage key a spec sets to say "I took this connection down on purpose,
 * leave it alone". Mirrors `helpers/keeper.ts#HEAL_SUPPRESSED_KEY` — duplicated
 * because this file is plain CommonJS run as its own process.
 *
 * The value is an EXPIRY TIMESTAMP (`Date.now() + 60_000` at set time), not a
 * bare flag: `jest --forceExit` or a worker that crashes between setting and
 * clearing it must not disarm the keeper's self-heal for the rest of the run.
 * localStorage survives reloads, so only a TTL self-disarms — an expired or
 * malformed value is treated as "not suppressed".
 */
const HEAL_SUPPRESSED_KEY = "drawdb-e2e-suppress-heal";

if (!wsEndpoint || !guiUrl) {
  process.stderr.write("[keeper] BROWSER_WS_ENDPOINT and GUI_URL are required\n");
  process.exit(2);
}

let browser = null;
let context = null;
let page = null;
let shuttingDown = false;
let healTimer = null;

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (healTimer) clearInterval(healTimer);
  try {
    if (context) {
      await context.close().catch(() => {});
    }
  } catch {}
  try {
    if (browser) {
      await browser.close().catch(() => {});
    }
  } catch {}
  process.exit(code);
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));

/**
 * Answer the editor's "Choose a database" modal if it is up. Mirrors
 * `helpers/keeper.ts#dismissDatabasePicker` — duplicated rather than shared
 * because this file is plain CommonJS run as its own process.
 */
async function dismissDatabasePicker(target) {
  const dialog = target.locator('[role="dialog"]').first();
  try {
    // WAIT for it, do not just count. The modal is rendered a tick or two after
    // the "AI Connected" tag appears, so a bare `count()` is a check-then-act
    // race that reads 0 and returns just before the dialog mounts — after which
    // every click a spec makes is intercepted. A short bounded wait closes the
    // window; the timeout is the "no modal here" answer and is swallowed.
    await dialog.waitFor({ state: "visible", timeout: 5000 });
  } catch {
    return;
  }
  try {
    await dialog.getByText("PostgreSQL", { exact: true }).first().click({ timeout: 10000 });
    await dialog.getByRole("button", { name: "Confirm" }).first().click({ timeout: 10000 });
    await dialog.waitFor({ state: "hidden", timeout: 15000 });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    process.stderr.write(`[keeper] database picker dismissal skipped: ${msg}\n`);
  }
}

/**
 * Reclaim the remote-control connection if this page has lost it.
 *
 * KEYED ON THE CONTROL PANEL'S DURABLE INDICATOR, not on a toast. The obvious
 * signal — the "connection taken over by another tab/window" toast — is up for
 * about three seconds, and this poll runs every five, so it was very likely to
 * be missed entirely: an inert heal that only looked like insurance. The
 * ControlPanel tag (`AI Connected` / `AI Disconnected`) is rendered for as long
 * as the state lasts, so a poll cannot miss it.
 *
 * A reload is safe for BOTH states the tag reports. `kicked` is terminal and
 * only a reload recovers it; a plain `disconnected` would retry on its own, so
 * reloading is merely redundant — and this only fires when the tab has been
 * disconnected across a whole poll interval, which the library's ~1s initial
 * backoff makes unusual.
 *
 * Deliberately tolerant: a spec may have navigated the page to about:blank
 * (that is how the "GUI is away" case is exercised), and healing that would
 * fight the spec. The URL check refuses to touch a page that is intentionally
 * away — and the localStorage opt-out below does the same for a spec that
 * takes the SOCKET down while staying on the GUI (the read-only spec), where a
 * reload would both land mid-assertion and, with the page offline, load a
 * network error page instead of the editor.
 */
async function healIfDisconnected() {
  if (shuttingDown || !page || page.isClosed()) return;
  try {
    if (!page.url().startsWith(guiUrl)) return;
    const suppressed = await page
      .evaluate((key) => {
        try {
          const value = window.localStorage.getItem(key);
          return value !== null && Number(value) > Date.now();
        } catch {
          return false;
        }
      }, HEAL_SUPPRESSED_KEY)
      .catch(() => false);
    if (suppressed) return;
    const disconnected = await page
      .getByText("AI Disconnected", { exact: true })
      .first()
      .isVisible();
    if (!disconnected) return;
    process.stderr.write("[keeper] page lost the connection; reloading to reclaim it\n");
    await page.reload({ timeout: 30000, waitUntil: "domcontentloaded" });
    await dismissDatabasePicker(page);
  } catch {
    // Navigating, detached, or simply not on the GUI. Try again next tick.
  }
}

(async () => {
  try {
    browser = await chromium.connect(wsEndpoint);
    context = await browser.newContext();
    page = await context.newPage();
    await page.goto(`${guiUrl}/`, {
      timeout: 30000,
      waitUntil: "domcontentloaded",
    });
    await page
      .getByText("AI Connected", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 30000 });

    // A brand-new browser profile has no saved diagram, so the editor opens
    // its "Choose a database" modal — a real modal that swallows every click.
    // Answer it here so the page the keeper hands to specs is USABLE, not just
    // connected. Best-effort: on any later load IndexedDB has a diagram and the
    // modal never appears.
    await dismissDatabasePicker(page);

    browser.on("disconnected", () => {
      process.stderr.write("[keeper] browser disconnected unexpectedly\n");
      shutdown(1);
    });

    healTimer = setInterval(() => {
      void healIfDisconnected();
    }, HEAL_POLL_MS);
    healTimer.unref?.();

    process.stdout.write(`${readyToken}\n`);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    process.stderr.write(`[keeper] failed to open page: ${msg}\n`);
    await shutdown(1);
  }
})();
