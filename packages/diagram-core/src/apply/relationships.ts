// Relationship ops. GUI parity source:
//   apps/gui/src/context/DiagramContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useRelationshipHandlers.js
//
// Relationships are single-shot: the backend generates the nanoid and sends
// the complete entity (add-relationship.tool.ts defaults `cardinality` to
// "many_to_one" and both constraints to "No action"), so the core just
// appends what it is given — the GUI validates nothing about the referenced
// tables/fields either.

import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { RelationshipsSlice } from "../slices.js";
import { hasEntityWithId } from "../state.js";
import { assertUniqueId } from "./duplicate-id.js";

export function applyAddRelationship<S extends RelationshipsSlice>(
  state: S,
  op: OpOf<"addRelationship">,
): S {
  // DEVIATION (deliberate): the core ALWAYS appends.
  //
  // DiagramContextProvider.addRelationship branches on `addToHistory`:
  //   - true  (what the wire always sends) -> appends. Same as here.
  //   - false -> `temp.splice(data.index, 0, data.relationship || data)`. That
  //     branch exists for undo/redo restores, but it is NOT unreachable for a
  //     wire payload: a plain relationship has no `index`, and
  //     `splice(undefined, 0, x)` coerces to 0, so the GUI would PREPEND it.
  // Prepending on a flag that only means "skip the undo stack" is incidental,
  // and history is out of scope for the core, so append wins.
  //
  // Verbatim append => the same id guard as everywhere else; rationale in
  // ./duplicate-id.ts. BEHAVIOUR CHANGE vs. the GUI's plain append (re-adding
  // an existing id used to duplicate it silently): no reachable GUI path
  // re-adds an existing relationship through this op — the undo/redo restore
  // uses the `addToHistory: false` splice branch described above, which is a
  // context-internal call, and the MCP tool mints a fresh nanoid per call.
  assertUniqueId("Relationship", op.data.id, state.relationships);

  return { ...state, relationships: [...state.relationships, op.data] };
}

export function applyUpdateRelationship<S extends RelationshipsSlice>(
  state: S,
  op: OpOf<"updateRelationship">,
): S {
  // DELIBERATELY STRICTER THAN THE GUI CONTEXT THIS WAS PORTED FROM — see
  // `applyUpdateField` (./fields.ts) for the full argument. The plain map this
  // replaces made an unknown id a silent no-op, so `update_relationship`
  // reported success for a typo'd id. `DiagramContextProvider.updateRelationship`
  // now carries that tolerance at the call site, asking `hasEntityWithId` before
  // it enters the `setRelationships` updater.
  //
  // Message and `details` parity with `applyDeleteRelationship` below.
  if (!hasEntityWithId(state.relationships, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Relationship with id "${op.id}" not found`, {
      id: op.id,
    });
  }

  return {
    ...state,
    relationships: state.relationships.map((r) => (r.id === op.id ? { ...r, ...op.updates } : r)),
  };
}

export function applyDeleteRelationship<S extends RelationshipsSlice>(
  state: S,
  op: OpOf<"deleteRelationship">,
): S {
  // DEVIATION (deliberate): the core ALWAYS throws NOT_FOUND. The GUI has no
  // explicit guard, so its behaviour depends on the flag
  // (DiagramContextProvider.jsx deleteRelationship):
  //   - addToHistory: true  (what the wire always sends) -> TypeError off
  //     `relationships[-1].name` while building the undo entry.
  //   - addToHistory: false -> SILENT no-op (the filter simply matches
  //     nothing).
  // Both are accidents of the undo bookkeeping rather than intent; a delete
  // that addressed nothing is an error, so the core reports it as one — on the
  // same `hasEntityWithId` condition `applyUpdateRelationship` accepts.
  if (!hasEntityWithId(state.relationships, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Relationship with id "${op.id}" not found`, {
      id: op.id,
    });
  }

  return { ...state, relationships: state.relationships.filter((r) => r.id !== op.id) };
}
