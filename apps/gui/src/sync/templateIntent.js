/**
 * "Open this template in the editor" — recorded on /templates, consumed once by
 * the editor.
 *
 * ## Why the intent exists at all
 *
 * Upstream's /templates buttons were `window.open("/", "_blank")` plus
 * `window.name = "t <id>" | "lt <id>"`: a FRESH TAB booted, read its own name
 * and seeded its contexts from the template. Neither half of that survives this
 * fork.
 *
 *   1. THE NEW TAB KICKS THE OLD ONE. Only one GUI may hold the remote-control
 *      socket (authless single-connection); a second one closes the first with
 *      code 4005, which is TERMINAL — the kicked tab never reconnects. Both tabs
 *      also autosave, so a shared Dexie row gets two writers. This is the exact
 *      pathology that got the File > "New window" menu entry deleted (504ac8c)
 *      and that made File > New stop opening a tab.
 *   2. BOOT-TIME SEEDING LOSES TO THE HANDSHAKE. The new tab OFFERS its
 *      document (`openDiagram`); when the backend already holds a session the
 *      answer is `pull`, and the tab ADOPTS the backend's state — throwing away
 *      the template it just seeded (see ./handshake.js). Template-open therefore
 *      only ever appeared to work when the backend had no session yet.
 *
 * So the template must not be loaded at boot AT ALL. It has to arrive the way
 * every other user-initiated document change arrives: as a swap performed AFTER
 * the tab is synced, whose content is submitted as an op — which is precisely
 * what File > New already does (`useCreateDiagram` -> `useLoadDiagram`). That
 * inverts the flow: /templates navigates THIS tab to the editor (no second
 * socket, no kick) and leaves behind a note saying what to do once the editor is
 * in a state where doing it is legal. This module is that note, the rule for
 * when to act on it, and the sequencing around both.
 *
 * ## Why sessionStorage
 *
 * The intent has to survive one route change (/templates unmounts, the editor
 * mounts) and must be scoped to this tab. React Router's `navigate(..., {
 * state })` also survives the mount — but it is stored in the HISTORY ENTRY, so
 * a reload of the editor REPLAYS it, and clearing it needs a follow-up
 * `navigate(replace)` in the consumer. sessionStorage keeps the lifetime under
 * this module's control, which is what lets the note survive a mid-wait reload
 * (below) while still being removed exactly once. Nothing in this app passes
 * cross-route state today (the one `useLocation` is App's scroll restorer), so
 * there was no existing pattern to prefer.
 *
 * ## READ IS NON-DESTRUCTIVE; only a TERMINAL VERDICT removes the note
 *
 * `peekTemplateIntent` leaves the key in place and `clearTemplateIntent` removes
 * it, called when the consumer RUNS or DROPS the intent — never merely on mount.
 * A take-on-mount read looks simpler and is wrong: the consumer may sit in
 * `INTENT_WAIT` for up to `INTENT_GRACE_MS` waiting for the handshake, and a
 * reload or a remount inside that window would silently destroy a request the
 * user is still waiting for. With the removal deferred, that reload REPLAYS the
 * intent, which is what the user expects from a page they just asked to open a
 * template.
 *
 * Exactly-once still holds: one editor per tab, the consumer emits at most one
 * terminal action per mount (see `stepTemplateIntent`), and the note is removed
 * as that action is taken.
 *
 * ## Two kinds, because the old two `window.name` ops meant different things
 *
 *   - FORK (`"lt <id>"` upstream): create a NEW diagram from the template. The
 *     template's ids must be re-minted (`../data/newDiagram.js`), which is what
 *     `useCreateDiagram` does.
 *   - EDIT (`"t <id>"` upstream): open the TEMPLATE ROW ITSELF, so autosave
 *     writes back to `db.templates`. That mode still rides `window.name`, which
 *     is why the `"t"` branches in `Workspace.jsx`/`ControlPanel.jsx` stay.
 *
 * ## Two independent expiries, both deliberate
 *
 *   - `INTENT_MAX_AGE_MS` — a STALE note is discarded on read. The note is only
 *     removed when an editor acts on it, so a user who clicks fork and then
 *     navigates to /docs instead leaves it sitting in sessionStorage; without an
 *     age check it would fire whenever they next open the editor in that tab,
 *     hours later.
 *   - `INTENT_GRACE_MS` — a note that cannot be ACTED ON yet is given a bounded
 *     wait, then dropped (see `planTemplateIntent`). A tab whose backend is down
 *     retries forever, so "wait until editable" has no upper bound of its own.
 */

import { SYNC_DISCONNECTED, SYNC_KICKED, isEditable } from "./syncStatus";

/** Create a new diagram from the template (upstream's `lt`). */
export const TEMPLATE_INTENT_FORK = "fork";
/** Open the template row itself for editing (upstream's `t`). */
export const TEMPLATE_INTENT_EDIT = "edit";

const KINDS = new Set([TEMPLATE_INTENT_FORK, TEMPLATE_INTENT_EDIT]);

/** No intent to act on (or one already acted on). */
export const INTENT_NONE = "none";
/** Not yet — the editor is still booting or still out of sync. */
export const INTENT_WAIT = "wait";
/** Do it now. */
export const INTENT_RUN = "run";
/** Give up: the tab is kicked, or has lost a connection it had. */
export const INTENT_DROP_UNSYNCED = "drop-unsynced";
/** Give up: the tab never became ready inside the grace window. */
export const INTENT_DROP_TIMEOUT = "drop-timeout";

const STORAGE_KEY = "drawdb.templateIntent";

/** How long a recorded-but-unacted-on intent stays valid. */
export const INTENT_MAX_AGE_MS = 5 * 60 * 1000;
/**
 * How long the consumer waits for the tab to become editable before dropping
 * the intent. Long enough for a socket connect plus an `openDiagram` round trip
 * on a slow link, short enough that it still fires while the user remembers
 * clicking the button.
 */
export const INTENT_GRACE_MS = 15 * 1000;
/**
 * How long the wait has to last before the user is TOLD about it.
 *
 * The "opening template…" notice exists for the case where the tab is not ready
 * yet and the page therefore looks like it ignored the button. The common case
 * is the opposite: the editor is already synced, the intent runs on the first or
 * second pass, and the template is on screen before a toast about opening it
 * would finish animating in — an announcement there is pure noise, and it
 * arrives AFTER the thing it announces.
 *
 * So the notice is emitted only if the wait is still going after this long.
 * Short enough to beat a user's "did that work?" reflex, long enough that a
 * normal boot never trips it.
 */
export const ANNOUNCE_AFTER_MS = 1000;

/** Is this a verdict that ENDS the intent (and so removes the note)? */
export function isTerminalIntentAction(action) {
  return action === INTENT_RUN || action === INTENT_DROP_UNSYNCED || action === INTENT_DROP_TIMEOUT;
}

/**
 * `sessionStorage`, or null.
 *
 * Read lazily (never cached at module load) so the store can be substituted in
 * tests, and guarded because MERELY TOUCHING it throws in some privacy modes.
 */
function storage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Record an intent for the editor to pick up. Overwrites any previous one — the
 * last button the user pressed is the one they meant.
 *
 * @returns true if it was recorded. False means no usable storage, and the
 *   caller must NOT navigate as if the template were about to open.
 */
export function requestTemplateIntent({ kind, templateId }) {
  if (!KINDS.has(kind)) return false;
  if (!Number.isInteger(templateId) || templateId <= 0) return false;
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify({ kind, templateId, at: Date.now() }));
    return true;
  } catch {
    // Full or blocked storage. Reported, not swallowed: see above.
    return false;
  }
}

/**
 * The pending intent, WITHOUT consuming it. Safe to call as often as needed.
 *
 * A note that is malformed or stale is treated as absent AND removed — it can
 * never be acted on, so leaving it in place would only make every later peek
 * pay to re-reject it (and would keep `hasPendingTemplateIntent` lying about a
 * pending request).
 *
 * @returns `{ kind, templateId }` or null.
 */
export function peekTemplateIntent() {
  const store = storage();
  if (!store) return null;
  let raw;
  try {
    raw = store.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  const parsed = parseIntent(raw);
  if (!parsed) clearTemplateIntent();
  return parsed;
}

/**
 * Is a usable intent waiting? For code that must only KNOW, never consume —
 * today `Workspace.jsx`'s boot load, which has to leave the database picker
 * closed because the incoming template carries its own dialect.
 */
export function hasPendingTemplateIntent() {
  return peekTemplateIntent() !== null;
}

/** Remove the note. Called on a TERMINAL verdict, and on junk. */
export function clearTemplateIntent() {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do: an unremovable note expires by age instead.
  }
}

function parseIntent(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { kind, templateId, at } = parsed;
  if (!KINDS.has(kind)) return null;
  if (!Number.isInteger(templateId) || templateId <= 0) return null;
  // A note whose timestamp is missing or in the future is not one this code
  // wrote; treat it as unusable rather than as fresh.
  if (!Number.isFinite(at) || at > Date.now() || Date.now() - at > INTENT_MAX_AGE_MS) return null;
  return { kind, templateId };
}

/**
 * WHEN may the intent be acted on? Pure, and separated from the component for
 * the same reason as ./handshake.js: it is a small branch whose failure modes
 * are invisible (a template that silently never opens, or one that replaces the
 * user's document at the wrong moment).
 *
 * THE RULE, in one line: run at the first moment a document swap is legal;
 * drop as soon as it is clear that moment is not coming.
 *
 *   - `documentLoaded` IS REQUIRED. The editor's own boot load writes the
 *     contexts through the raw setters; a swap that lands mid-load ends up half
 *     overwritten by it. In connected mode this is implied anyway (the handshake
 *     waits on the same signal — ./documentReady.js), but standalone mode has no
 *     handshake and needs it stated.
 *   - `isEditable(status)` IS THE GATE, not a proxy for it. `standalone` is
 *     editable from boot; `synced` is the only connected status that is. The
 *     consumer re-checks `canEdit()` after its own awaits, exactly as the other
 *     swap paths do (../hooks/useLoadDiagram.js).
 *   - KICKED and DISCONNECTED DROP IMMEDIATELY. `kicked` is terminal, and a
 *     `disconnected` tab has already lost a session it had — in both cases the
 *     user is looking at a read-only editor with a banner, and quietly holding
 *     their template request open across an unbounded reconnect is worse than
 *     telling them it did not happen.
 *   - Everything else (`connecting`, or a boot load still in flight) WAITS, up
 *     to `graceMs`, then drops as a TIMEOUT — a verdict kept DISTINCT from the
 *     one above because the user-facing reason differs: nothing has gone wrong
 *     with a connection, the tab simply never got ready.
 *
 * @param intent         the peeked intent, or null.
 * @param status         a `SYNC_*` status (./syncStatus.js).
 * @param documentLoaded has the editor's own initial load settled?
 * @param waitedMs       how long since the intent was first seen.
 * @param graceMs        the bound on waiting.
 * @returns `INTENT_NONE` | `INTENT_WAIT` | `INTENT_RUN` | `INTENT_DROP_UNSYNCED`
 *   | `INTENT_DROP_TIMEOUT`.
 */
export function planTemplateIntent({
  intent,
  status,
  documentLoaded,
  waitedMs = 0,
  graceMs = INTENT_GRACE_MS,
}) {
  if (!intent) return INTENT_NONE;
  if (status === SYNC_KICKED || status === SYNC_DISCONNECTED) return INTENT_DROP_UNSYNCED;
  if (documentLoaded && isEditable(status)) return INTENT_RUN;
  return waitedMs >= graceMs ? INTENT_DROP_TIMEOUT : INTENT_WAIT;
}

/** The consumer's starting sequencing state. */
export function initialTemplateIntentState() {
  return { seenAt: null, announced: false, done: false };
}

/**
 * ONE STEP of the consumer's sequencing, as a pure reducer.
 *
 * The verdict (`planTemplateIntent`) is only half of the behaviour; the other
 * half is the bookkeeping AROUND it, and that half is what actually protects the
 * user's document:
 *
 *   - WHEN THE CLOCK STARTED. `waitedMs` is measured from the first step that
 *     SAW the intent, not from the component mounting, so a note that appears
 *     late still gets its full grace window.
 *   - AT MOST ONE TERMINAL ACTION, EVER. Once RUN has been emitted, a status
 *     flap (synced -> disconnected -> synced, which any reconnect produces) must
 *     not emit a second RUN — that would fork the template twice — nor a DROP
 *     toast for an intent that already ran. `done` closes that off, and it lives
 *     here rather than in a component ref so the sequence can be asserted
 *     without a React tree and a live socket.
 *   - ONE ANNOUNCEMENT, AND ONLY FOR A WAIT THAT LASTS. The "opening template"
 *     notice goes out at most once, and not before `announceAfterMs` of waiting
 *     — see `ANNOUNCE_AFTER_MS`. The effect it is emitted from re-runs on every
 *     status change, and an instant open must not announce itself at all.
 *   - WHEN TO LOOK AGAIN. `wakeAt` is the next moment the verdict can change on
 *     its own (the announcement threshold, then the grace deadline). Every other
 *     input to the reducer already pushes a new step; those two are clock-only,
 *     so the caller needs a timer, and computing WHICH deadline is next belongs
 *     with the rules rather than in the component.
 *
 * @param state the previous state (`initialTemplateIntentState()` to begin).
 * @param input `{ intent, status, documentLoaded, now, graceMs?, announceAfterMs? }`.
 * @returns `{ action, announce, wakeAt, state }` — `announce` asks the caller to
 *   tell the user the template is on its way; `wakeAt` is a timestamp to re-step
 *   at while WAITing (null otherwise); `state` must be carried into the next
 *   step.
 */
export function stepTemplateIntent(
  state,
  {
    intent,
    status,
    documentLoaded,
    now,
    graceMs = INTENT_GRACE_MS,
    announceAfterMs = ANNOUNCE_AFTER_MS,
  },
) {
  if (state.done || !intent) {
    return { action: INTENT_NONE, announce: false, wakeAt: null, state };
  }
  const seenAt = state.seenAt ?? now;
  const action = planTemplateIntent({
    intent,
    status,
    documentLoaded,
    waitedMs: now - seenAt,
    graceMs,
  });
  if (action === INTENT_WAIT) {
    const announce = !state.announced && now - seenAt >= announceAfterMs;
    const announced = state.announced || announce;
    return {
      action,
      announce,
      // Once the notice is out (or was never due, because the thresholds are
      // configured the other way round), the deadline is all that is left.
      wakeAt: announced ? seenAt + graceMs : Math.min(seenAt + announceAfterMs, seenAt + graceMs),
      state: { seenAt, announced, done: false },
    };
  }
  return {
    action,
    announce: false,
    wakeAt: null,
    state: { seenAt, announced: state.announced, done: true },
  };
}
