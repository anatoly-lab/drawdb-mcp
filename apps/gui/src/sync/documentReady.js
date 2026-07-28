/**
 * "The editor's document has finished loading AND is on screen."
 *
 * WHY THE HANDSHAKE NEEDS IT. `SyncBridge` OFFERS the GUI's diagram to the
 * backend (`openDiagram`), and the backend ADOPTS that offer when it holds no
 * session yet. The socket, though, is usually up before Dexie has handed the
 * editor its last diagram — so a handshake that fired on `connected` alone
 * would offer an EMPTY document and the backend would adopt the emptiness.
 * That is now unrecoverable: the backend's copy is the authoritative one, so
 * the adopted emptiness would come straight back on the next `pull` and the
 * editor's autosave would write the loss through to IndexedDB.
 *
 * ## "Loaded" is not the same as "committed" — and only the second one counts
 *
 * The obvious signal, `load().finally(markDocumentReady)`, is WRONG. `load()`
 * resolves inside a microtask; `whenDocumentReady()` resumes `SyncBridge`'s
 * async body in the microtask right after it, which can run BEFORE React has
 * re-rendered with the loaded state. `readDocument()` would then read the
 * pre-load contexts and offer an empty document — the exact failure the signal
 * exists to prevent.
 *
 * So the signal is raised from an EFFECT that observes the load having
 * committed. The ordering this relies on, precisely:
 *
 *   1. `load()`'s promise callbacks call `setTables(...)`, `setAreas(...)`, …
 *      — those updates are ENQUEUED.
 *   2. `load().finally(...)` sets a `documentLoaded` flag — enqueued AFTER
 *      them. React applies queued updates in order, so no commit can contain
 *      `documentLoaded === true` without also containing everything from (1).
 *   3. React commits. `useDiagramDocument`'s LAYOUT effect refreshes the
 *      snapshot `readDocument()` reads (layout effects run before passive
 *      effects of the same commit).
 *   4. The passive effect in `Workspace` sees `documentLoaded` and calls
 *      `markDocumentReady()`.
 *
 * By (4) the loaded document is committed and visible to `readDocument()`.
 *
 * A module-level promise rather than React state: the waiter lives inside an
 * async effect body, the signal is produced by a different component
 * (`Workspace`), and it must survive a `SyncBridge` remount without ever
 * un-resolving. `markDocumentReady` is idempotent for the same reason —
 * `Workspace`'s load effect re-runs whenever `load` changes identity.
 */

let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});
let marked = false;

/**
 * Signal that the initial document load has COMMITTED. Idempotent.
 *
 * MUST be called from an effect (or later), never straight from a promise
 * callback — see the ordering note above.
 */
export function markDocumentReady() {
  if (marked) return;
  marked = true;
  resolveReady();
}

/** Resolves once `markDocumentReady` has been called (immediately, after). */
export function whenDocumentReady() {
  return ready;
}
