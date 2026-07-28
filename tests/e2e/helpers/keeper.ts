import { Browser, Page, chromium } from "playwright";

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
