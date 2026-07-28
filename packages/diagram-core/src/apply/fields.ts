// Field ops. GUI parity source:
//   apps/gui/src/context/DiagramContextProvider.jsx (updateField / deleteField)
//   apps/gui/src/remote-control/handlers/useFieldHandlers.js

import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DatabaseSlice, RelationshipsSlice, TablesSlice } from "../slices.js";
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
  // useFieldHandlers.js: when a field is RETYPED, the type's defaults are
  // back-filled the same way as on add. The hook is generic, so the PARTIAL
  // updates object goes through as-is (no cast).
  //
  // The `op.updates &&` half is NOT dead code the types make redundant: the
  // schema requires `updates`, but the GUI handler this replaces guarded
  // `params.updates && ...` and no-opped on a missing payload rather than
  // throwing. Callers reach this function directly (the React contexts do,
  // bypassing `parseOp`), so the tolerance is kept.
  const updates =
    op.updates && typeof op.updates.type === "string"
      ? deps.applyFieldTypeDefaults(op.updates, state.database)
      : op.updates;

  // DiagramContextProvider.updateField is a plain nested map: unknown
  // table/field ids are a silent no-op. Kept.
  return {
    ...state,
    tables: state.tables.map((table) => {
      if (table.id !== op.tableId) return table;
      return {
        ...table,
        fields: table.fields.map((field) =>
          field.id === op.fieldId ? { ...field, ...updates } : field,
        ),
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
