/**
 * The last collection values the editor COMMITTED, mirrored for the submit
 * layer so that whole-collection ops can CHAIN inside one React tick.
 *
 * ## The problem this solves
 *
 * A handful of GUI mutations are not expressible as a single entity op and
 * ship the whole array instead (see `./ops.js`, SET). Those sites compute the
 * new array from the value React rendered with — and that value does not move
 * until the next commit. So N such calls in ONE tick all derive from the SAME
 * starting array and only the LAST one survives on the backend.
 *
 * That is not hypothetical. Undoing a table deletion runs
 * `a.data.relationship.forEach((x) => addRelationship(x, false))` and then
 * `addTable(...)`: with two cascaded relationships the editor restores both and
 * the shadow keeps one. And crucially it is a SILENT divergence — a stale-but-
 * well-formed SET is accepted by the backend, so no error fires and the repair
 * path in `SyncBridge` never runs.
 *
 * ## The fix — the `nextIdRef` pattern, one level up
 *
 * Exactly like `AreasContextProvider`'s `nextIdRef`: keep the value the submit
 * layer last SHIPPED, advance it SYNCHRONOUSLY on every derived SET, and
 * re-sync it from React state on every commit. INVARIANT: at rest
 * `committed[name]` equals the context's array; it only runs ahead mid-tick.
 *
 * ## Why a module, not a ref per provider
 *
 * Two of the SET sites live in `ControlPanel` (the undo splices), not in the
 * providers. Per-provider refs would leave those sites deriving from the
 * render snapshot while the provider's ref held something newer — the two
 * would disagree about what the backend has. One mirror keeps every SET site,
 * wherever it lives, on the same chain. It is module state for the same reason
 * `opQueue` is: there is exactly one editor document per tab.
 *
 * ## Limits, stated plainly
 *
 * TWO KINDS OF WRITE BYPASS THE CHAIN. Both are harmless today and both are
 * repaired by the commit re-sync on the very next render; they are written
 * down so the next person does not have to rediscover them.
 *
 * 1. SINGLE-ENTITY OPS DO NOT ADVANCE THE MIRROR. `addTable`, `deleteArea`,
 *    ... go straight to `submitOp`, so a derived SET issued after one of them
 *    *within the same tick* would derive from an array that is one entity
 *    behind. No current flow does that — the undo restores are SET-only.
 *
 * 2. TWO SITES STILL CALL PLAIN `submitCollection`, not the derived form:
 *    `EditorSidePanel/TablesTab/TablesTab.jsx` and
 *    `EditorSidePanel/RelationshipsTab/RelationshipsTab.jsx`, both for
 *    drag-to-reorder. They are legitimately exempt: a reorder ships the array
 *    the drag library just produced, which is a COMPLETE statement of the new
 *    collection rather than something derived from the previous value, and a
 *    single pointer-driven drop can never land two of them in one tick. They
 *    do leave the mirror stale until the commit effect re-syncs it, so a
 *    derived SET fired in the same tick as a reorder would build on the
 *    pre-reorder array — again, no flow does that.
 */

const EMPTY = Object.freeze([]);

const committed = {
  tables: EMPTY,
  relationships: EMPTY,
  areas: EMPTY,
  notes: EMPTY,
  enums: EMPTY,
  types: EMPTY,
};

/** The collections this module tracks. */
export const TRACKED_COLLECTIONS = Object.freeze(Object.keys(committed));

/**
 * Re-sync one collection from a COMMITTED React value. Providers call this
 * from an effect, so it always runs after the value is on screen.
 */
export function syncCommittedCollection(name, value) {
  committed[name] = value ?? EMPTY;
}

/** Re-sync every collection at once — used after a whole-document push. */
export function syncCommittedDocument(document) {
  for (const name of TRACKED_COLLECTIONS) {
    committed[name] = document?.[name] ?? EMPTY;
  }
}

/** The array the submit layer believes the backend holds. */
export function readCommittedCollection(name) {
  return committed[name];
}

/**
 * Advance the chain: derive the next array from the last one the submit layer
 * shipped, record it, and hand it back for the caller to submit.
 *
 * Separated from the submit itself so `ops.js` owns op SHAPE and this module
 * owns the chain — and so the chaining is unit-testable without a transport.
 */
export function deriveCommittedCollection(name, derive) {
  const next = derive(committed[name]);
  committed[name] = next;
  return next;
}

/** TEST-ONLY: put the mirror back to its initial state. */
export function resetCommittedCollections() {
  for (const name of TRACKED_COLLECTIONS) {
    committed[name] = EMPTY;
  }
}
