/**
 * The read-only gate: the live sync status, and the mutation guard derived
 * from it.
 *
 * FRAMEWORK-FREE, like ./opQueue.js and ./remoteOrigin.js, and for the same
 * reason: the entity contexts have to ask "may I mutate?" from inside plain
 * event-handler code, and the answer must not be a render-time value that a
 * stale closure can be holding. One socket, one document, one tab — a
 * module-level singleton is the honest shape. `useSyncStatus` (./useSyncStatus.js)
 * is the React view of it.
 *
 * ## Where the guard sits, and why there
 *
 * At the ENTITY CONTEXTS' exported functions — every `add*`/`update*`/`delete*`
 * plus the raw collection setters. That is the narrowest layer every
 * interaction path already funnels through: canvas drags, side-panel forms,
 * keyboard shortcuts, paste, drag-to-reorder, import, clear, version restore.
 * Guarding there means a new component cannot open a hole by forgetting a
 * `layout.readOnly` check; the per-component checks (which the app already had,
 * for version-viewing mode) stay as the AFFORDANCE layer — buttons that look
 * dead — while this is the one that is load-bearing.
 *
 * Blocking is a SILENT NO-OP, never a throw. The banner already explains the
 * state; a throw from inside a React event handler or a state updater would
 * take down the render for a case that is entirely expected.
 *
 * ## Two bypasses, both mandatory
 *
 * 1. REMOTE-ORIGINATED WRITES. A server->client push, the handshake's
 *    adoption and the repair pull all land in these very same context
 *    functions (that is the whole handler design — see ./remoteOrigin.js).
 *    Those writes are exactly what must keep working while the tab is
 *    "read-only": read-only means the USER cannot edit, not that the backend
 *    cannot. `canEdit()` therefore ORs in `isRemoteOrigin()`.
 *
 * 2. DOCUMENT LOAD (`runUnguarded`). The editor's own boot load populates the
 *    contexts through the raw setters, and it runs in the pre-handshake window
 *    — precisely when the gate is shut. Blocking it would leave the editor
 *    empty and the handshake would then OFFER that empty document, which is
 *    the exact data loss chunk 5 phase 3's `whenDocumentReady` ordering exists
 *    to prevent.
 *
 * The two are kept separate deliberately, because `runAsRemote` ALSO suppresses
 * op submission and `runUnguarded` must not. At boot that distinction is
 * invisible (no transport is installed yet, so the load's `submitDocument` is
 * dropped either way and the real offer is the handshake's `readDocument()`).
 * It becomes load-bearing for a load that runs AFTER the handshake — today
 * `returnToCurrentDiagram` — where the DOC op is the only thing that tells the
 * backend the document was replaced.
 *
 * ## Document SWAPS are BLOCKED UPSTREAM, not guarded here
 *
 * THE RULE: while the tab is sync-read-only, no user-initiated document swap
 * may START. Opening a diagram, importing, deleting the current diagram,
 * loading a version, leaving version view — each of those rewrites the whole
 * document AND a pile of surrounding state (`diagramId`, `title`, `transform`,
 * `window.name`, the Dexie row).
 *
 * A guard cannot make those safe, because it only covers the document half.
 * The surrounding state is plain component state that no gate touches, so a
 * swap run under a shut gate HALF-APPLIES: the editor ends up holding diagram
 * B's identity with diagram A's content, and the moment the gate reopens
 * autosave writes A's tables into B's Dexie row. Silently destroying B is a
 * strictly worse outcome than the swap simply not happening.
 *
 * So every entry point to a swap — menu item, modal OK button, keyboard
 * shortcut, list item — is DISABLED on `layout.readOnly` (which folds in this
 * gate's status; see ../context/LayoutContextProvider.jsx) or, where version
 * viewing legitimately needs the control, on the sync status alone
 * (`useSyncReadOnly`). The banner is what explains the dead controls.
 */

import { isRemoteControlEnabled } from "../remote-control/enabled";
import { isRemoteOrigin } from "./remoteOrigin";
import { SYNC_CONNECTING, SYNC_STANDALONE, isEditable } from "./syncStatus";

/**
 * The status a tab starts in — decided by the env flag at module load rather
 * than by a component mounting.
 *
 * If it were seeded on `<SyncBridge>`'s mount there would be one render in
 * which remote control is enabled and the editor still reports itself
 * editable. Nothing can be clicked in that render, but "the gate opens by
 * default and something closes it later" is the wrong default for a gate.
 */
const initialStatus = isRemoteControlEnabled() ? SYNC_CONNECTING : SYNC_STANDALONE;

let status = initialStatus;
let unguardedDepth = 0;
const listeners = new Set();

/** The current sync status (one of the `SYNC_*` constants). */
export function getSyncStatus() {
  return status;
}

/**
 * Publish the status. Called by `<SyncBridge>`, which is the only component
 * that can see both halves of it (the socket's state and whether the
 * handshake for THAT socket has finished).
 */
export function setSyncStatus(next) {
  if (next === status) return;
  status = next;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Back to the module's boot status. `<SyncBridge>`'s unmount uses it so a
 * torn-down editor does not leave the app pinned to a stale `synced`.
 */
export function resetSyncStatus() {
  setSyncStatus(initialStatus);
}

/** Subscribe to status changes. Returns an unsubscribe function. */
export function subscribeSyncStatus(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * May a mutation proceed right now? True when the tab is editable, when the
 * write is the backend's own, or inside `runUnguarded`.
 */
export function canEdit() {
  return isEditable(status) || isRemoteOrigin() || unguardedDepth > 0;
}

/**
 * Run `fn` outside the gate — for writes that are neither user edits nor
 * remote pushes (today: the editor's document load). Depth-counted and
 * promise-aware for the same reasons as `runAsRemote`.
 */
export function runUnguarded(fn) {
  unguardedDepth += 1;
  let result;
  try {
    result = fn();
  } catch (error) {
    unguardedDepth -= 1;
    throw error;
  }
  if (result != null && typeof result.then === "function") {
    return result.then(
      (value) => {
        unguardedDepth -= 1;
        return value;
      },
      (error) => {
        unguardedDepth -= 1;
        throw error;
      },
    );
  }
  unguardedDepth -= 1;
  return result;
}

/**
 * One wrapper per wrapped function, FOREVER.
 *
 * Identity stability is not cosmetic here. Consumers put these functions in
 * dependency arrays — `Workspace`'s `load` callback lists the raw setters, and
 * `Note.jsx` has an effect keyed on `updateNote` — and both of those are stable
 * today (a `useState` setter; a `useCallback([])`). Minting a fresh wrapper on
 * every render would make `load` change identity every render, and the mount
 * effect that depends on it would re-run the document load in a loop.
 *
 * Keying the cache on the ORIGINAL function means the wrapper is exactly as
 * stable as what it wraps: stable ones stay stable, and a provider function
 * that already changes every render keeps doing so (its dead wrappers are
 * collected with it, which is why this is a WeakMap).
 */
const wrappers = new WeakMap();

function guard(key, fn) {
  // A key that names nothing callable is a TYPO in a provider's MUTATIONS
  // list, and the honest failure for it is loud-but-harmless: `WeakMap.set`
  // would throw on `undefined` and take the whole editor's render with it,
  // which turns a one-word mistake into a white screen. Left unwrapped, the
  // member keeps whatever value it had and the console says which key is
  // wrong.
  if (typeof fn !== "function") {
    console.error(
      `[editGuard] guardMutations: "${key}" is not a function (got ${typeof fn}) - not guarded. ` +
        `Fix the MUTATIONS list that names it.`,
    );
    return fn;
  }
  const cached = wrappers.get(fn);
  if (cached !== undefined) return cached;
  const wrapped = (...args) => (canEdit() ? fn(...args) : undefined);
  wrappers.set(fn, wrapped);
  return wrapped;
}

/**
 * Return a copy of a context value whose `keys` are wrapped so they no-op
 * while the gate is shut.
 *
 * Applied to the whole provider value rather than to each function at its
 * definition: the list of mutating keys is then stated ONCE, next to the
 * provider's public surface, where a newly added mutation is visibly missing
 * from it.
 *
 * @param value the context value object
 * @param keys  the names of its mutating functions
 */
export function guardMutations(value, keys) {
  const guarded = { ...value };
  for (const key of keys) {
    guarded[key] = guard(key, value[key]);
  }
  return guarded;
}
