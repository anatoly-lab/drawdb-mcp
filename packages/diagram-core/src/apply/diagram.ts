// Diagram-level ops. GUI parity source:
//   apps/gui/src/remote-control/handlers/useDiagramHandlers.js

import { deepClone } from "../clone.js";
import { DB } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import type { OpOf } from "../ops.js";
import type { DrawDBArea, DrawDBNote, DrawDBRelationship, DrawDBTable } from "../schemas.js";
import type { DatabaseSlice } from "../slices.js";
import { ensureEnumIds, ensureTypeIds } from "../state.js";
import type { DiagramState } from "../state.js";

export function applySetDatabase<S extends DatabaseSlice>(state: S, op: OpOf<"setDatabase">): S {
  // The GUI validates nothing here — `setDatabase` is a raw setter.
  return { ...state, database: op.database };
}

export function applyImportDiagram(
  state: DiagramState,
  op: OpOf<"importDiagram">,
  deps: DiagramCoreDeps,
): DiagramState {
  // `importDiagram` is the ONE op that stores caller-supplied entities
  // wholesale. Zod's parse only rebuilds the objects it describes — the loose
  // schemas' unknown keys, `z.array(z.looseObject({}))` entities and
  // `z.unknown()` values all pass through BY REFERENCE — so clone the payload
  // here to guarantee the new state shares nothing mutable with the caller.
  const imported = deepClone(op.diagram);
  const clear = op.clearCurrent !== false;

  // The imported collections are user-supplied JSON the GUI does not
  // validate beyond `diagramImportSchema`'s "array of objects" — the casts
  // mirror `setTables(importedDiagram.tables)` and friends.
  const tables = imported.tables as DrawDBTable[] | undefined;
  const relationships = imported.relationships as DrawDBRelationship[] | undefined;
  const areas = imported.areas as DrawDBArea[] | undefined;
  const notes = imported.notes as DrawDBNote[] | undefined;

  if (clear) {
    // Replace EVERY collection so nothing of the previous diagram leaks
    // through; a missing `database` falls back to the generic default.
    return {
      ...state,
      database: imported.database ?? DB.GENERIC,
      tables: tables ?? [],
      relationships: relationships ?? [],
      // NOTE: area/note ids are taken AS-IS (the GUI calls the raw setter and
      // never re-packs indices on import). A payload with gaps or duplicates
      // stays that way until the next add/delete.
      areas: areas ?? [],
      notes: notes ?? [],
      // Imported enums/types may lack stable ids (legacy exports,
      // hand-written JSON) — back-fill nanoids so id-based lookups work.
      enums: ensureEnumIds(imported.enums, deps.generateId),
      types: ensureTypeIds(imported.types, deps.generateId),
    };
  }

  // Merge mode: only keys present in the payload are replaced.
  const next: DiagramState = { ...state };
  if (imported.database !== undefined) next.database = imported.database;
  if (tables !== undefined) next.tables = tables;
  if (relationships !== undefined) next.relationships = relationships;
  if (areas !== undefined) next.areas = areas;
  if (notes !== undefined) next.notes = notes;
  if (imported.enums !== undefined) next.enums = ensureEnumIds(imported.enums, deps.generateId);
  if (imported.types !== undefined) next.types = ensureTypeIds(imported.types, deps.generateId);
  return next;
}
