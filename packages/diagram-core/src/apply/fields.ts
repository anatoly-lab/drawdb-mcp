// Field ops. GUI parity source:
//   apps/gui/src/context/DiagramContextProvider.jsx (updateField / deleteField)
//   apps/gui/src/remote-control/handlers/useFieldHandlers.js

import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DatabaseSlice, RelationshipsSlice, TablesSlice } from "../slices.js";
import { hasField } from "../state.js";
import { assertUniqueId } from "./duplicate-id.js";

export function applyAddField<S extends DatabaseSlice & TablesSlice>(
  state: S,
  op: OpOf<"addField">,
  deps: DiagramCoreDeps,
): S {
  const table = state.tables.find((t) => t.id === op.tableId);
  // Message parity with useFieldHandlers.js (note: no quotes around the id).
  if (!table) {
    throw new DiagramCoreError("NOT_FOUND", `Table ${op.tableId} not found`, {
      tableId: op.tableId,
    });
  }

  // `addField` has no default mode — it ALWAYS appends the caller's entity
  // verbatim — so it gets the same id guard, scoped to THIS table's fields (a
  // field id only has to be unique within its table). Rationale in
  // ./duplicate-id.ts.
  //
  // BEHAVIOUR CHANGE vs. the GUI's plain append: re-adding an existing field id
  // used to duplicate it silently. No reachable GUI path does that (undo/redo
  // re-adds go through the contexts' splice/SET-style setters, not this op) and
  // the MCP tool mints a fresh nanoid per call.
  assertUniqueId("Field", op.field.id, table.fields);

  const field = deps.applyFieldTypeDefaults(op.field, state.database);
  return {
    ...state,
    tables: state.tables.map((t) =>
      t.id === op.tableId ? { ...t, fields: [...t.fields, field] } : t,
    ),
  };
}

export function applyUpdateField<S extends DatabaseSlice & TablesSlice>(
  state: S,
  op: OpOf<"updateField">,
  deps: DiagramCoreDeps,
): S {
  // DELIBERATELY STRICTER THAN THE GUI CONTEXT THIS WAS PORTED FROM.
  // `DiagramContextProvider.updateField` is a plain nested map, so an unknown
  // table/field id was a silent no-op, and that parity was kept here at first.
  // It is the wrong answer for the MCP path this reducer now serves: an AI
  // assistant supplies field ids by hand, and `update_field` reporting
  // "Field <typo> updated successfully" while changing nothing is the most
  // expensive failure mode there is. Both ids are therefore validated, as
  // applyDeleteField below already does. (applyAddField validates the table
  // only — it has no field to find yet.)
  //
  // THE GUI KEEPS ITS TOLERANCE AT THE CALL SITE, not here. Both callers
  // (DiagramContextProvider.updateField and the `updateField` push handler in
  // remote-control/handlers/useFieldHandlers.js) run this inside a `setTables`
  // updater, where a throw kills the render instead of reaching a caller, so
  // they ask `hasField` first and hand `prev` back when the answer is no. That
  // split — strict core, ONE tolerant in-updater guard — is exactly the shape
  // AreasContextProvider.updateArea and NotesContextProvider.updateNote
  // already carry over the strict applyUpdateArea/applyUpdateNote. (It is NOT
  // the shape deleteTable/deleteField/deleteRelationship use: those pre-validate
  // strictly OUTSIDE the updater as well, because they have a caller to throw
  // to and a second slice to keep consistent.)
  //
  // THE `update*` FAMILY IS SPLIT ON STRICTNESS, knowingly. updateArea,
  // updateNote and now updateField reject an unknown id; applyUpdateTable
  // (./tables.ts), applyUpdateRelationship (./relationships.ts),
  // applyUpdateEnum (./enums.ts) and applyUpdateType (./types.ts) are still
  // tolerant, so those four tools still report success for a typo'd id over
  // MCP. Deliberately out of scope here rather than tracked anywhere but this
  // comment: each one needs its own GUI call-site guard and e2e coverage.
  //
  // `hasField` is the acceptance test, and the same one the GUI's two call
  // sites use, so the guard cannot drift from their skip condition.
  if (!hasField(state, op.tableId, op.fieldId)) {
    // Which half of the address is missing only matters for the message, so it
    // is resolved here on the cold path rather than on every call.
    // Message parity with applyAddField above (note: no quotes around the id).
    if (!state.tables.some((t) => t.id === op.tableId)) {
      throw new DiagramCoreError("NOT_FOUND", `Table ${op.tableId} not found`, {
        tableId: op.tableId,
      });
    }
    // Both ids in `details`, like applyDeleteField — the pair is the address.
    throw new DiagramCoreError(
      "NOT_FOUND",
      `Field ${op.fieldId} not found in table ${op.tableId}`,
      { tableId: op.tableId, fieldId: op.fieldId },
    );
  }

  // useFieldHandlers.js: when a field is RETYPED, the type's defaults are
  // back-filled the same way as on add. The hook is generic, so the PARTIAL
  // updates object goes through as-is (no cast).
  //
  // The `op.updates &&` half is NOT dead code the types make redundant: the
  // schema requires `updates`, but the GUI handler this replaces guarded
  // `params.updates && ...` and no-opped on a missing payload rather than
  // throwing. Callers reach this function directly (the React contexts do,
  // bypassing `parseOp`), so that tolerance is kept — it is about a missing
  // PAYLOAD, which addresses a real field, not about an unknown id.
  const updates =
    op.updates && typeof op.updates.type === "string"
      ? deps.applyFieldTypeDefaults(op.updates, state.database)
      : op.updates;

  return {
    ...state,
    // Short binders here, unlike applyAddField/applyDeleteField above: the pair
    // was validated by predicate rather than by lookup, so there is no `table`
    // in scope for a longer name to be read as referring to.
    tables: state.tables.map((t) => {
      if (t.id !== op.tableId) return t;
      return {
        ...t,
        fields: t.fields.map((f) => (f.id === op.fieldId ? { ...f, ...updates } : f)),
      };
    }),
  };
}

export function applyDeleteField<S extends TablesSlice & RelationshipsSlice>(
  state: S,
  op: OpOf<"deleteField">,
): S {
  const table = state.tables.find((t) => t.id === op.tableId);
  const field = table?.fields.find((f) => f.id === op.fieldId);
  // useFieldHandlers.js throws the same terse message for both a missing
  // table and a missing field (it uses `table?.fields`).
  if (!table || !field) {
    throw new DiagramCoreError("NOT_FOUND", "Field not found", {
      tableId: op.tableId,
      fieldId: op.fieldId,
    });
  }

  return {
    ...state,
    // Cascade: relationships anchored on THIS table+field pair are dropped
    // (DiagramContextProvider.deleteField).
    relationships: state.relationships.filter(
      (r) =>
        !(
          (r.startTableId === op.tableId && r.startFieldId === op.fieldId) ||
          (r.endTableId === op.tableId && r.endFieldId === op.fieldId)
        ),
    ),
    tables: state.tables.map((t) =>
      t.id === op.tableId ? { ...t, fields: t.fields.filter((f) => f.id !== op.fieldId) } : t,
    ),
  };
}
