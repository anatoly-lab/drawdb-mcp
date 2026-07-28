import { Page } from "playwright";
import { waitForWsConnected } from "../helpers/browser";
import {
  attachToKeeper,
  detachFromKeeper,
  dismissDatabasePicker,
  getGuiUrl,
  interceptRemoteControlSocket,
  setKeeperHealSuppressed,
} from "../helpers/keeper";
import { callTool, callToolAsync } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";

interface ToolResult {
  success?: boolean;
  tableId?: string;
  areaId?: number | string;
  noteId?: number | string;
  json?: string;
  summary?: {
    tableCount?: number;
    areaCount?: number;
    noteCount?: number;
    tables?: { id: string; name: string }[];
    areas?: { id: number; name: string }[];
    notes?: { id: number; content: string }[];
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
async function waitUntil(describe: string, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await check()) return;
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
 * The tests below are SEQUENTIAL and share state on purpose: the GUI-away test
 * needs the GUI to leave and come back, and the one after it asserts on what
 * that left behind. There is one reset, at the start (the concurrency block at
 * the end resets again for its own count assertions).
 *
 * They drive the KEEPER's page (`helpers/keeper.ts`) rather than opening one:
 * a second GUI connection kicks the keeper with close code 4005 and every
 * later spec in the suite would run without a GUI.
 */
describe("Sync (backend as source of truth)", () => {
  let uiTableName: string;
  const pushedTableName = "pushed_table";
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
    // Leave the suite the way it was found: a connected GUI on the editor,
    // with the keeper's self-heal armed.
    await withKeeperPage(async (page) => {
      if (!page.url().startsWith(getGuiUrl())) {
        await page.goto(`${getGuiUrl()}/`, {
          timeout: UI_TIMEOUT_MS,
          waitUntil: "domcontentloaded",
        });
      }
      // BEFORE waiting for the socket, not after. If the read-only test died
      // with the heal suppressed and the page disconnected, waiting first would
      // time out here with the insurance still switched off — and the keeper
      // would spend the rest of the run unable to reclaim its connection.
      await setKeeperHealSuppressed(page, false);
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

  it("pushes an MCP write to the attached GUI", async () => {
    // THE PUSH CHANNEL, ASSERTED. Every other spec in the suite calls a tool
    // and then reads the BACKEND back, so since the backend became the source
    // of truth they would all still pass with the server->client push
    // completely broken — the browser would just sit there showing a stale
    // document. This is the one test that fails in that world.
    const added = callTool("add_table", {
      name: pushedTableName,
      fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
    }) as ToolResult;
    expect(added.success).toBe(true);

    await withKeeperPage(async (page) => {
      await waitForWsConnected(page);
      // No polling loop needed: the locator wait IS the bounded poll, and the
      // name is one the GUI could not have invented (a UI-created table is
      // `table_<nanoid>`), so seeing it proves it arrived over the socket.
      await page
        .getByText(pushedTableName, { exact: true })
        .first()
        .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    });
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

  it("goes read-only while the socket is down, and editable again when it returns", async () => {
    // A-STRICT, END TO END. A tab that edits while it cannot submit is not
    // working offline, it is diverging from the document of record — so the
    // editor locks itself until it is back in sync. The unit suite already
    // pins the STATE MACHINE (`syncStatus.test.js`) and the guard's semantics
    // (`editGuard.test.js`); what neither can show is that a real socket loss
    // in a real browser reaches the user: banner up, controls dead, and both
    // undone on reconnect. That wiring is the only thing asserted here.
    //
    // The whole broken window lives inside ONE `withKeeperPage` block: the
    // interception belongs to this CDP connection, so a crash here leaves a GUI
    // that reconnects by itself rather than a suite with no browser. What a
    // crash CAN leave behind is the suppressed keeper heal, so `afterAll`
    // clears that too.
    const tableCountBefore = (callTool("get_diagram", {}) as ToolResult).summary?.tableCount;
    expect(typeof tableCountBefore).toBe("number");

    await withKeeperPage(async (page) => {
      await waitForWsConnected(page);
      await dismissDatabasePicker(page);
      const addTable = page.getByRole("button", { name: "Add table" }).first();
      const banner = page.getByText(/Disconnected from the AI backend/).first();

      // Baseline: synced means editable, and no banner. Without this the
      // assertions below could all pass on an editor that was dead already.
      expect(await addTable.isEnabled()).toBe(true);
      expect(await banner.isVisible()).toBe(false);

      // The keeper's self-heal reloads a page that has been disconnected for a
      // whole poll interval — insurance that would land in the middle of these
      // assertions, since this test disconnects on purpose.
      await setKeeperHealSuppressed(page, true);
      const fault = await interceptRemoteControlSocket(page);
      try {
        // Same editor, same connection, now running through the switch.
        await waitForWsConnected(page);
        await dismissDatabasePicker(page);

        await fault.break();

        // 1. The banner: the ONLY thing that explains the dead controls, since
        //    the guard blocks silently by design. This is the `disconnected`
        //    variant specifically — the tab HAD a connection and lost it, which
        //    is what makes it different from the boot-time `connecting` state.
        await banner.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
        await page
          .getByText("AI Disconnected", { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });

        // 2. The affordance: "Add table" is the canonical write control, and
        //    it is disabled off `layout.readOnly`, which the sync status is
        //    folded into. Polled rather than read once — it flips on the same
        //    render as the banner, but tying the assertion to the condition
        //    instead of to render timing is the house rule.
        await waitUntil("the Add table button to go dead", () => addTable.isDisabled());

        // 3. And it heals itself: the library's backoff reconnects, the
        //    handshake re-runs, the gate reopens. No reload, no user action.
        fault.heal();
        await waitForWsConnected(page);
        await banner.waitFor({ state: "hidden", timeout: UI_TIMEOUT_MS });
        await waitUntil("the Add table button to come back", () => addTable.isEnabled());
      } finally {
        await fault.dispose();
        await setKeeperHealSuppressed(page, false);
      }
    });

    // PUT THE PAGE BACK ON A DIRECT SOCKET, from a connection that never
    // installed the interception. Reloading before detaching would only open
    // another proxied socket, which the detach then turns into a ghost the
    // backend still counts as a live GUI — and the next MCP write would block
    // on pushing to it for the full 30s. Detach first, re-attach, THEN
    // navigate. `goto` to the same URL rather than `reload()` here — this is a
    // fresh CDP attach (`withKeeperPage`) with no prior navigation entry of
    // its own to reload, and a `goto` to the GUI's root is equivalent: it
    // still forces a fresh, direct socket the way the comment above requires.
    await withKeeperPage(async (page) => {
      await page.goto(`${getGuiUrl()}/`, { timeout: UI_TIMEOUT_MS, waitUntil: "domcontentloaded" });
      await waitForWsConnected(page);
      await dismissDatabasePicker(page);
    });

    // Nothing was written while the tab was locked — the read-only state is
    // about the DOCUMENT, not just about the buttons.
    const after = callTool("get_diagram", {}) as ToolResult;
    expect(after.summary?.tableCount).toBe(tableCountBefore);
  });

  /**
   * Two MCP writes IN FLIGHT AT ONCE, which nothing else in the suite does —
   * every other spec calls `callTool`, and that blocks the process until the
   * answer comes back.
   *
   * Worth its own test because of what areas and notes are: their ids are ARRAY
   * INDICES, reassigned on every change, and `add_note` is not even one op but
   * two (append, then update the note at the index the append returned). Both
   * are only safe because `DiagramStateService` is a serialized single writer;
   * if concurrent tool calls could interleave inside it, the second op of one
   * `add_note` would land on somebody else's note. That is the failure this
   * pins — and it is the exact class of bug the reviews kept finding.
   */
  describe("Concurrent MCP writes", () => {
    const areaNames = ["parallel_area_a", "parallel_area_b", "parallel_area_c"];
    const noteContents = ["parallel note a", "parallel note b", "parallel note c"];

    beforeAll(() => {
      resetDiagram();
    });

    it("keeps index ids and their entities in step when writes overlap", async () => {
      const results = (await Promise.all([
        ...areaNames.map((name) => callToolAsync("add_area", { name })),
        ...noteContents.map((content) => callToolAsync("add_note", { title: content, content })),
      ])) as ToolResult[];

      for (const result of results) {
        expect(result.success).toBe(true);
      }

      // Ids are indices into an append-only list, so a set of concurrent adds
      // must hand out exactly 0..n-1 — no duplicates (two writers reading the
      // same length) and no gaps.
      const areaIds = results.slice(0, areaNames.length).map((r) => Number(r.areaId));
      const noteIds = results.slice(areaNames.length).map((r) => Number(r.noteId));
      const ascending = (a: number, b: number) => a - b;
      expect([...areaIds].sort(ascending)).toEqual([0, 1, 2]);
      expect([...noteIds].sort(ascending)).toEqual([0, 1, 2]);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.areaCount).toBe(areaNames.length);
      expect(diagram.summary?.noteCount).toBe(noteContents.length);

      // Check that the id each call reported still addresses the entity that
      // call created. Worth noting this is currently redundant with the
      // count/dupe checks above: appends never re-pack these index ids, only
      // deletes do, and this test has none. It becomes the load-bearing
      // assertion the day a delete is added here — keeping it now for that day.
      const expectedAreas = new Map(areaIds.map((id, i) => [id, areaNames[i]]));
      for (const area of diagram.summary?.areas ?? []) {
        expect(area.name).toBe(expectedAreas.get(area.id));
      }
      const expectedNotes = new Map(noteIds.map((id, i) => [id, noteContents[i]]));
      for (const note of diagram.summary?.notes ?? []) {
        expect(note.content).toBe(expectedNotes.get(note.id));
      }
    });
  });
});
