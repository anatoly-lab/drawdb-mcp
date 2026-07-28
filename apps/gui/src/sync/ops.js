/**
 * Op SHAPING for the two mutations the op vocabulary cannot express directly.
 *
 * `packages/diagram-core/src/ops.ts` has one op per MUTATING wire command, and
 * every GUI choke point that maps 1:1 onto one of them calls `submitOp` with
 * that op itself. Two GUI mutations have no such op:
 *
 *   SET(collection) — "this whole collection is now exactly this array".
 *     Produced by the raw-setter sites: drag-to-reorder in the side panel, the
 *     undo splices that re-insert an element at a recorded index, and the
 *     legacy index-addressed `TypesContext` shim. None of them is an
 *     add/update/delete of one entity; all of them are "here is the new array".
 *
 *   DOC — "the document is now exactly this state".
 *     Produced by the document-level sites: clear, open, import, version
 *     restore, and the editor's own load path.
 *
 * Both ride `importDiagram`, which is the op for "store these collections":
 * MERGE mode (`clearCurrent: false`) replaces only the keys present in the
 * payload, which is precisely SET; CLEAR mode replaces every collection, which
 * is precisely DOC. Nothing new goes on the wire.
 *
 * WHY DOC IS ALWAYS ALL SEVEN KEYS: a document-level site is the one moment
 * where the GUI knows the complete answer, so shipping the whole state makes
 * the op SELF-HEALING — whatever the shadow had drifted to, it is now exactly
 * the GUI's document again. Callers therefore pass every collection, including
 * the ones they did not themselves write (for those, the current value).
 */

import { DB } from "../data/constants";
import { deriveCommittedCollection, syncCommittedDocument } from "./committedCollections";
import { submitOp } from "./opQueue";

/**
 * SET: replace one collection wholesale.
 *
 * @param collection one of tables/relationships/areas/notes/enums/types
 * @param items      the array the GUI just committed
 */
export function submitCollection(collection, items) {
  submitOp({
    type: "importDiagram",
    diagram: { [collection]: items ?? [] },
    clearCurrent: false,
  });
}

/**
 * SET, derived from the last array the submit layer shipped rather than from
 * the caller's render snapshot — so that several SETs in ONE React tick
 * compose instead of overwriting each other.
 *
 * USE THIS, not `submitCollection`, at every site that rebuilds a collection
 * from its previous contents. See ./committedCollections.js for why a stale
 * SET is the one divergence nothing else can detect: it is well-formed, the
 * backend accepts it, and no error ever reaches the repair path.
 *
 * @param collection one of tables/relationships/areas/notes/enums/types
 * @param derive     (previous) => next — must be PURE; it is called once.
 * @returns the derived array, so callers can reuse it.
 */
export function submitDerivedCollection(collection, derive) {
  const next = deriveCommittedCollection(collection, derive);
  submitCollection(collection, next);
  return next;
}

/**
 * DOC: replace the whole document.
 *
 * Every key is normalised the way `readDocument` normalises it, because the
 * backend's `diagramSchema` requires all seven and legacy Dexie records are
 * missing some of them.
 */
export function submitDocument(document) {
  const diagram = {
    database: document.database ?? DB.GENERIC,
    tables: document.tables ?? [],
    relationships: document.relationships ?? [],
    areas: document.areas ?? [],
    notes: document.notes ?? [],
    enums: document.enums ?? [],
    types: document.types ?? [],
  };
  submitOp({ type: "importDiagram", diagram, clearCurrent: true });
  // A DOC op states the whole document, so it also RE-BASES the derived-SET
  // chain: anything shipped after this must build on what was just sent, not
  // on whatever the mirror happened to hold before.
  syncCommittedDocument(diagram);
}
