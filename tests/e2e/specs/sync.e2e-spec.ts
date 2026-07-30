import { Locator, Page } from "playwright";
import { waitForWsConnected } from "../helpers/browser";
import {
  attachToKeeper,
  detachFromKeeper,
  dismissDatabasePicker,
  getGuiUrl,
  interceptRemoteControlSocket,
  setKeeperHealSuppressed,
} from "../helpers/keeper";
import { callTool } from "../helpers/mcp";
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
/**
 * How long a modal is given to appear before "it did not appear" is believed.
 *
 * The one fixed wait in this file, and it is a fixed wait for the right reason:
 * `waitUntil` exists to stop polling a clock instead of a condition, but the
 * ABSENCE of a modal is not a condition — there is nothing to poll for, so the
 * only honest test is to give the app a beat and then look.
 */
const MODAL_SETTLE_MS = 1_500;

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

async function diagramTableNames(): Promise<string[]> {
  const diagram = (await callTool("get_diagram", {})) as ToolResult;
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
  // Attached per interaction rather than once per file: a CDP connection is
  // cheap to make and there is no reason to hold one open across the MCP calls
  // between two UI interactions.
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
 * Open the ControlPanel's "File" dropdown.
 *
 * ROLE AND TEXT ONLY, no test ids: nothing in this codebase carries one, and
 * the two things reached for here are as stable as a test id would be. The
 * trigger is the menu bar's category label — `t("file")`, rendered by
 * `ControlPanel.jsx` as the dropdown's child — and the entries are Semi's
 * `Dropdown.Item`, which renders `role="menuitem"` with `aria-disabled`.
 *
 * The dropdown is HOVER-triggered (Semi's default), and `click()` hovers on the
 * way in, so one click both opens the menu and leaves the virtual cursor on the
 * trigger — which is what keeps the menu up afterwards, since Playwright only
 * moves the mouse when told to. A test that wants the menu to stay open must
 * therefore simply not click anything else.
 */
async function openFileMenu(page: Page): Promise<void> {
  await page.getByText("File", { exact: true }).first().click({ timeout: UI_TIMEOUT_MS });
  await fileMenuEntry(page, "New").waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
}

/** One entry of the currently open menu, by its visible label. */
function fileMenuEntry(page: Page, name: string): Locator {
  return page.getByRole("menuitem", { name, exact: true }).first();
}

/** The "Create new diagram" modal, scoped so the assertions cannot pick up another dialog. */
function newDiagramDialog(page: Page): Locator {
  return page.locator('[role="dialog"]').filter({ hasText: "Create new diagram" }).first();
}

/** Drive File > New > Blank > Create, exactly as a user would. */
async function createBlankDiagramFromMenu(page: Page): Promise<void> {
  await openFileMenu(page);
  await fileMenuEntry(page, "New").click({ timeout: UI_TIMEOUT_MS });

  const dialog = newDiagramDialog(page);
  await dialog.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
  // The "Blank" tile. Selecting it explicitly rather than relying on the
  // modal's unselected default, because those are only INCIDENTALLY the same
  // thing (-1 and 0 both mean blank) and a user does click the tile.
  await dialog.getByText("Blank", { exact: true }).first().click({ timeout: UI_TIMEOUT_MS });
  await dialog
    .getByRole("button", { name: "Create", exact: true })
    .first()
    .click({ timeout: UI_TIMEOUT_MS });
  // The modal is closed SYNCHRONOUSLY, before the Dexie writes it kicks off, so
  // this resolving does not mean the swap is done — the assertions that follow
  // wait for the swap itself.
  await dialog.waitFor({ state: "hidden", timeout: UI_TIMEOUT_MS });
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
    await resetDiagram();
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
    await waitUntil(`the UI-created table "${uiTableName}" to reach the backend`, async () =>
      (await diagramTableNames()).includes(uiTableName),
    );

    const diagram = (await callTool("get_diagram", {})) as ToolResult;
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
    const added = (await callTool("add_table", {
      name: pushedTableName,
      fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
    })) as ToolResult;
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
    const added = (await callTool("add_table", {
      name: headlessTableName,
      fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
    })) as ToolResult;
    expect(added.success).toBe(true);
    expect(typeof added.tableId).toBe("string");

    const headlessDiagram = (await callTool("get_diagram", {})) as ToolResult;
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
    const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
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
    const tableCountBefore = ((await callTool("get_diagram", {})) as ToolResult).summary
      ?.tableCount;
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
    const after = (await callTool("get_diagram", {})) as ToolResult;
    expect(after.summary?.tableCount).toBe(tableCountBefore);
  });

  /**
   * "File > New", which in this fork is a DOCUMENT SWAP OF THIS TAB rather than
   * upstream's `window.open("/")` — a second window would kick this one off the
   * socket (close code 4005) and then adopt the backend's existing diagram, so
   * "new" showed the old chart in a new window.
   *
   * Swapping in place makes it the same kind of operation as Open or Import,
   * and it inherits their two obligations: the backend must end up holding the
   * NEW document (a DOC op that replaces, not merges), and the whole path must
   * be shut while the tab cannot submit — which is the second test here.
   */
  describe("File > New", () => {
    const preNewTableName = "before_new_table";
    const outageTableName = "survives_the_outage";

    beforeAll(async () => {
      await resetDiagram();
    });

    it("swaps the tab onto a fresh document, and the backend adopts it", async () => {
      const added = (await callTool("add_table", {
        name: preNewTableName,
        fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
      })) as ToolResult;
      expect(added.success).toBe(true);
      expect(await diagramTableNames()).toContain(preNewTableName);

      await withKeeperPage(async (page) => {
        await waitForWsConnected(page);
        await dismissDatabasePicker(page);
        // Wait for the push to LAND before creating the new diagram. Without
        // this the test would happily pass against a tab that had been empty
        // all along, which is the one thing it is not trying to prove.
        await page
          .getByText(preNewTableName, { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });

        await createBlankDiagramFromMenu(page);

        // The tab's half of the swap: the side panel's own count of what it is
        // holding, which is zero because this is a blank diagram.
        await page
          .getByText("Tables (0)", { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      });

      // The backend's half. The DOC op the swap submits carries `clearCurrent`,
      // so the authoritative state is REPLACED — a merge would leave the table
      // the tab has just walked away from sitting in the diagram of record.
      await waitUntil("the backend to hold the new, empty document", async () => {
        const diagram = (await callTool("get_diagram", {})) as ToolResult;
        return diagram.summary?.tableCount === 0;
      });
      expect(await diagramTableNames()).not.toContain(preNewTableName);

      // The OUTGOING diagram is only gone from the backend: it is still a row
      // in Dexie, reachable from Open. That half is the editor's own business
      // and there is no MCP surface that can see it, so it is not asserted here
      // — noted so a future reader does not read the assertion above as "the
      // old diagram was destroyed".
    });

    it("is inert while the socket is down", async () => {
      // A "new diagram" while disconnected is the WORST case of the divergence
      // the A-strict gate exists to prevent: not one unsubmitted edit but a
      // whole document the backend never hears about, plus a new Dexie identity
      // for the tab. So the menu entry is disabled off `layout.readOnly` — this
      // pins that, and pins that the diagram of record survives the outage.
      const added = (await callTool("add_table", {
        name: outageTableName,
        fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
      })) as ToolResult;
      expect(added.success).toBe(true);
      const before = await diagramTableNames();
      expect(before).toContain(outageTableName);

      await withKeeperPage(async (page) => {
        await waitForWsConnected(page);
        await dismissDatabasePicker(page);
        // Let the push land BEFORE the fault is installed. Two reasons: the
        // tab should be holding the same document the backend is when the
        // outage starts, and `interceptRemoteControlSocket` reloads the page —
        // a reload racing the push would reopen the tab on a Dexie row that
        // never saw the table, which has nothing to do with what is being
        // tested here.
        await page
          .getByText(outageTableName, { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });

        // Same discipline as the read-only test above: the keeper's self-heal
        // reloads a page that has been disconnected for a poll interval, and
        // this test disconnects on purpose, so the heal is suppressed for the
        // duration and restored in the `finally`.
        await setKeeperHealSuppressed(page, true);
        const fault = await interceptRemoteControlSocket(page);
        try {
          await waitForWsConnected(page);
          await dismissDatabasePicker(page);

          const newEntry = fileMenuEntry(page, "New");
          const dialog = newDiagramDialog(page);

          // Baseline: the entry is live while connected. An entry that was dead
          // already would make everything below pass for no reason.
          await openFileMenu(page);
          expect(await newEntry.isEnabled()).toBe(true);

          // The menu is deliberately LEFT OPEN across the break — nothing here
          // moves the mouse, so Semi's hover dropdown stays up, and the same
          // entry re-rendering as disabled is exactly what is being watched.
          await fault.break();
          await page
            .getByText("AI Disconnected", { exact: true })
            .first()
            .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
          await waitUntil("File > New to go dead", () => newEntry.isDisabled());

          // Greyed out is not the claim; INERT is. `force` is required
          // precisely BECAUSE the entry is disabled: an ordinary click would
          // wait for it to become actionable and then fail on the timeout,
          // which would pass this test for entirely the wrong reason.
          await newEntry.click({ force: true, timeout: UI_TIMEOUT_MS });
          await sleep(MODAL_SETTLE_MS);
          expect(await dialog.isVisible()).toBe(false);

          // And it comes back on its own, with no reload and no user action.
          fault.heal();
          await waitForWsConnected(page);
          await waitUntil("File > New to come back", () => newEntry.isEnabled());
        } finally {
          await fault.dispose();
          await setKeeperHealSuppressed(page, false);
        }
      });

      // PUT THE PAGE BACK ON A DIRECT SOCKET from a connection that never
      // installed the interception — see the read-only test for the full
      // explanation of why the order (dispose, detach, re-attach, navigate)
      // matters and what a ghost socket costs the specs that follow.
      await withKeeperPage(async (page) => {
        await page.goto(`${getGuiUrl()}/`, {
          timeout: UI_TIMEOUT_MS,
          waitUntil: "domcontentloaded",
        });
        await waitForWsConnected(page);
        await dismissDatabasePicker(page);
        // The tab is back on the same document it had before the outage.
        await page
          .getByText(outageTableName, { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      });

      // The document of record is untouched: no empty diagram was ever
      // submitted, and the reconnect handshake did not adopt one either.
      expect([...(await diagramTableNames())].sort()).toEqual([...before].sort());
    });
  });

  /**
   * Two MCP writes IN FLIGHT AT ONCE, which nothing else in the suite does —
   * every other spec awaits each `callTool` before making the next one, so no
   * two of its calls ever overlap.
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

    beforeAll(async () => {
      await resetDiagram();
    });

    it("keeps index ids and their entities in step when writes overlap", async () => {
      // NOT awaited one by one: every call is STARTED here and only then are
      // they collected, so all six are on the wire at the same time over the
      // one shared session. Awaiting inside the `map` would serialise them and
      // this test would silently stop testing anything.
      const results = (await Promise.all([
        ...areaNames.map((name) => callTool("add_area", { name })),
        ...noteContents.map((content) => callTool("add_note", { title: content, content })),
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

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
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
