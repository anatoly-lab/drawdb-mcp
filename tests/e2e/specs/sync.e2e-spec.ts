import { Page } from "playwright";
import { waitForWsConnected } from "../helpers/browser";
import {
  attachToKeeper,
  detachFromKeeper,
  dismissDatabasePicker,
  getGuiUrl,
} from "../helpers/keeper";
import { callTool } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

interface ToolResult {
  success?: boolean;
  tableId?: string;
  json?: string;
  summary?: {
    tableCount?: number;
    tables?: { id: string; name: string }[];
  };
  [k: string]: unknown;
}

interface ExportedDiagram {
  database: string;
  tables: { id: string; name: string }[];
  [k: string]: unknown;
}

const UI_TIMEOUT_MS = 30_000;
/** Ceiling for the bounded polls below. Generous: they exit on the condition, not the clock. */
const POLL_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll `check` until it is true, or fail with `describe`.
 *
 * Used INSTEAD OF A FIXED SLEEP wherever the spec is waiting on a real
 * condition (an op reaching the backend, a socket closing). A fixed sleep is
 * both slower than it needs to be and, on a loaded CI box, occasionally too
 * short — the two failure modes of an e2e suite nobody wants to debug.
 */
async function waitUntil(describe: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out after ${POLL_TIMEOUT_MS}ms waiting for: ${describe}`);
}

function diagramTableNames(): string[] {
  const diagram = callTool("get_diagram", {}) as ToolResult;
  return (diagram.summary?.tables ?? []).map((t) => t.name);
}

/**
 * Assert that NO page in the keeper's browser is on the GUI origin — the
 * "there is no browser attached" precondition, checked rather than assumed.
 *
 * There is no MCP tool that reports whether the backend holds a GUI connection,
 * so this is the closest observable condition, and it is the one the spec
 * actually controls. It is bounded-polled rather than read once because the
 * browser may still be finalising the navigation when the goto resolves.
 */
async function waitUntilGuiAway(): Promise<void> {
  const guiUrl = getGuiUrl();
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let urls: string[] = [];
  while (Date.now() < deadline) {
    urls = await withKeeperBrowser((pages) => pages.map((p) => p.url()));
    if (!urls.some((url) => url.startsWith(guiUrl))) return;
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Timed out after ${POLL_TIMEOUT_MS}ms waiting for every page to leave the GUI. Still open: ${urls.join(", ")}`,
  );
}

/** Run `fn` against the page the browser keeper is holding. */
async function withKeeperPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  // Attached per interaction rather than once per file: `callTool` shells out
  // with `execFileSync`, which BLOCKS this process for the duration of the MCP
  // call, and there is no reason to hold a live CDP socket across that.
  const { browser, page } = await attachToKeeper();
  try {
    return await fn(page);
  } finally {
    await detachFromKeeper(browser);
  }
}

/** Run `fn` against EVERY page in the keeper's browser (used to prove none is on the GUI). */
async function withKeeperBrowser<T>(fn: (pages: Page[]) => T): Promise<T> {
  const { browser } = await attachToKeeper();
  try {
    return fn(browser.contexts().flatMap((context) => context.pages()));
  } finally {
    await detachFromKeeper(browser);
  }
}

/**
 * Sync between the backend's authoritative diagram and the GUI, in both
 * directions — the contract chunk 5 phase 3 introduced.
 *
 * The three tests below are SEQUENTIAL and share state on purpose: the second
 * needs the GUI to leave and come back, and the third asserts on what the
 * second left behind. There is one reset, at the start.
 *
 * They drive the KEEPER's page (`helpers/keeper.ts`) rather than opening one:
 * a second GUI connection kicks the keeper with close code 4005 and every
 * later spec in the suite would run without a GUI.
 */
describe("Sync (backend as source of truth)", () => {
  let uiTableName: string;
  const headlessTableName = "headless_table";

  beforeAll(async () => {
    // RE-HOME THE KEEPER FIRST. This spec is the only one that navigates the
    // shared page away, so a run that died mid-test (or an `afterAll` that never
    // got to run) can leave it parked on about:blank — and then the other nine
    // specs execute against a GUI that does not exist. They would still pass,
    // since the backend no longer needs a browser, but they would silently stop
    // testing the push path. Putting the page back is cheap and makes this
    // spec's blast radius its own.
    await withKeeperPage(async (page) => {
      if (!page.url().startsWith(getGuiUrl())) {
        process.stderr.write("[e2e] keeper page was not on the GUI; navigating it back\n");
        await page.goto(`${getGuiUrl()}/`, {
          timeout: UI_TIMEOUT_MS,
          waitUntil: "domcontentloaded",
        });
      }
      await waitForWsConnected(page);
      await dismissDatabasePicker(page);
    });
    resetDiagram();
  });

  afterAll(async () => {
    // Leave the suite the way it was found: a connected GUI on the editor.
    await withKeeperPage(async (page) => {
      if (!page.url().startsWith(getGuiUrl())) {
        await page.goto(`${getGuiUrl()}/`, {
          timeout: UI_TIMEOUT_MS,
          waitUntil: "domcontentloaded",
        });
      }
      await waitForWsConnected(page);
      await dismissDatabasePicker(page);
    });
  });

  it("submits a GUI edit to the backend (submitOp)", async () => {
    // A real UI interaction — the side panel's "Add table" button — so the op
    // travels the whole local-edit path: context function -> submitOp -> queue
    // -> the backend's `submitOp` handler -> `DiagramStateService.apply`.
    uiTableName = await withKeeperPage(async (page) => {
      await waitForWsConnected(page);
      await dismissDatabasePicker(page);
      // NOT `exact: true`: Semi renders the leading plus icon with
      // `aria-label="plus"`, so the accessible name is "plus Add table".
      await page.getByRole("button", { name: "Add table" }).first().click();
      // The editor names a UI-created table `table_<nanoid>`; the MCP tool
      // always names it from its input. So the prefix alone proves provenance.
      const header = page.getByText(/^table_/).first();
      await header.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      return (await header.textContent())?.trim() ?? "";
    });

    expect(uiTableName).toMatch(/^table_/);

    // The op rides a debounced, single-flight queue, so poll for the ARRIVAL
    // rather than guessing how long it takes.
    await waitUntil(`the UI-created table "${uiTableName}" to reach the backend`, () =>
      diagramTableNames().includes(uiTableName),
    );

    const diagram = callTool("get_diagram", {}) as ToolResult;
    expect(diagram.success).toBe(true);
    expect(diagram.summary?.tableCount).toBe(1);
    expect((diagram.summary?.tables ?? []).map((t) => t.name)).toContain(uiTableName);
  });

  it("writes with NO GUI attached, and the returning GUI adopts the result", async () => {
    // 1. Send the GUI away. This is the capability the whole phase exists for:
    //    with the tools writing `DiagramStateService` first and pushing second,
    //    an absent browser is not an error.
    await withKeeperPage(async (page) => {
      await page.goto("about:blank", { timeout: UI_TIMEOUT_MS, waitUntil: "domcontentloaded" });
    });
    // NO SLEEP HERE, and none is needed: `goto` resolves once the NEW document
    // is committed, which means the old one — and the WebSocket living in it —
    // has already been torn down. What is asserted instead is the precondition
    // itself: no page in this browser is on the GUI origin any more.
    await waitUntilGuiAway();

    // 2. Headless write + headless read. Before phase 3 both threw
    //    "DrawDB client is not connected".
    const added = callTool("add_table", {
      name: headlessTableName,
      fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
    }) as ToolResult;
    expect(added.success).toBe(true);
    expect(typeof added.tableId).toBe("string");

    const headlessDiagram = callTool("get_diagram", {}) as ToolResult;
    expect(headlessDiagram.success).toBe(true);
    expect((headlessDiagram.summary?.tables ?? []).map((t) => t.name)).toEqual(
      expect.arrayContaining([uiTableName, headlessTableName]),
    );

    // 3. Bring the GUI back. Its `openDiagram` offer loses (the backend already
    //    holds the session), it is told to `pull`, and it ADOPTS — which is why
    //    a table created while it was gone is on screen.
    await withKeeperPage(async (page) => {
      await page.goto(`${getGuiUrl()}/`, { timeout: UI_TIMEOUT_MS, waitUntil: "domcontentloaded" });
      await waitForWsConnected(page);
      await dismissDatabasePicker(page);
      await page
        .getByText(headlessTableName, { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    });
  });

  it("agrees with the GUI after the reconnect", async () => {
    const exported = callTool("export_diagram", { formatted: false }) as ToolResult;
    expect(exported.success).toBe(true);
    const diagram = JSON.parse(exported.json as string) as ExportedDiagram;

    const names = diagram.tables.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([uiTableName, headlessTableName]));

    await withKeeperPage(async (page) => {
      await waitForWsConnected(page);
      // The side panel's tab label is the GUI's own count of what it is
      // holding; every exported table must also be on screen by name.
      await page
        .getByText(`Tables (${diagram.tables.length})`, { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      for (const name of names) {
        await page
          .getByText(name, { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      }
    });
  });
});
