// Duplicate-id rejection for the VERBATIM-APPEND paths.
//
// INTERNAL: deliberately not re-exported from ./index.ts. It is an
// implementation detail shared by the `add*` reducers, not public API.

import { DiagramCoreError } from "../errors.js";
import { hasEntityWithId } from "../state.js";

/**
 * Reject an append whose id is already taken in the target collection.
 *
 * WHY THIS EXISTS. Every `add*` op that carries a MATERIALIZED entity
 * (`addTable`/`addEnum`/`addType` with non-null `data`, and `addField` /
 * `addRelationship`, which have no default mode at all) stores the caller's id
 * verbatim — so nothing else stops the same id landing twice.
 *
 * That matters because `submitOp` IS NOT IDEMPOTENT. A client that loses the
 * connection mid-flight cannot tell whether its op committed, and its only
 * sane recoveries are "retry" or "resync". Without this guard a retry silently
 * appends a duplicate: every subsequent `find`-by-id hits the first copy,
 * `update` writes to both, `delete` removes both, and the corruption surfaces
 * far from its cause. With it, the retry gets a clean, addressable failure and
 * the client can pull the authoritative state instead.
 *
 * `VALIDATION` (not a new code) on purpose: it maps to `BAD_REQUEST` at the
 * ORPC boundary, which is exactly the "application error, go resync" signal —
 * a transport-level or unknown failure would be the wrong story to tell.
 *
 * Areas and notes need none of this: their ids ARE the array index and the
 * `id === length` guard in areas.ts / notes.ts already makes a duplicate
 * unrepresentable.
 *
 * The presence test itself is `hasEntityWithId` (../state.ts) — the same
 * predicate the `update*`/`delete*` reducers accept ids on, asked for the
 * opposite verdict. One spelling of "is this id in this collection", so an
 * `add*` cannot come to disagree with them about what "already there" means.
 *
 * @param kind Capitalised entity name for the message ("Table", "Field", ...).
 * @param id   The incoming entity's id.
 * @param taken The collection the entity is about to join.
 */
export function assertUniqueId(kind: string, id: string, taken: readonly { id: string }[]): void {
  if (hasEntityWithId(taken, id)) {
    throw new DiagramCoreError("VALIDATION", `${kind} with id "${id}" already exists`, { id });
  }
}
