// Table ops. GUI parity source:
//   apps/gui/src/context/DiagramContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useTableHandlers.js

import { DB, defaultBlue } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBTable } from "../schemas.js";
import type { DatabaseSlice, RelationshipsSlice, TablesSlice } from "../slices.js";
import { hasEntityWithId } from "../state.js";
import { assertUniqueId } from "./duplicate-id.js";

export function applyAddTable<S extends DatabaseSlice & TablesSlice>(
  state: S,
  op: OpOf<"addTable">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBTable } {
  // MATERIALIZED ADD: non-null `data` means "append this exact table".
  // No id minting, no defaults, no normalisation — the caller already owns a
  // fully-formed entity (it built one from a default add, or is replaying a
  // materialised op) and the whole point is that the entity that lands is
  // byte-for-byte the one it handed over. `result` is that same object, so a
  // caller can keep addressing it by the id it chose.
  //
  // `data: null` keeps the GUI's two-phase behaviour below: mint a default
  // table and hand it back for the caller to fill in.
  //
  // The id is guarded: see `assertUniqueId` in ./duplicate-id.ts for why every
  // verbatim-append path rejects an id that is already taken (short version:
  // `submitOp` is not idempotent, and a retry must fail cleanly rather than
  // corrupt the collection with a duplicate).
  if (op.data != null) {
    assertUniqueId("Table", op.data.id, state.tables);
    return { state: { ...state, tables: [...state.tables, op.data] }, result: op.data };
  }

  // Id order matters for deterministic id generators: the context takes the
  // table's nanoid first, then the default field's.
  const id = deps.generateId();
  const table: DrawDBTable = {
    id,
    name: `table_${id}`,
    x: deps.pan.x,
    y: deps.pan.y,
    locked: false,
    fields: [
      {
        name: "id",
        // DiagramContextProvider.jsx: generic diagrams use INT, everything
        // else INTEGER.
        type: state.database === DB.GENERIC ? "INT" : "INTEGER",
        default: "",
        check: "",
        primary: true,
        unique: false,
        unsigned: true,
        notNull: true,
        increment: true,
        comment: "",
        id: deps.generateId(),
      },
    ],
    comment: "",
    indices: [],
    color: defaultBlue,
  };

  return { state: { ...state, tables: [...state.tables, table] }, result: table };
}

export function applyUpdateTable<S extends TablesSlice>(state: S, op: OpOf<"updateTable">): S {
  // DELIBERATELY STRICTER THAN THE GUI CONTEXT THIS WAS PORTED FROM, for the
  // reason spelled out at length on `applyUpdateField` (./fields.ts): the plain
  // map it replaces made an unknown id a silent no-op, and `update_table` then
  // answered "Table <typo> updated successfully" having changed nothing.
  // `DiagramContextProvider.updateTable` keeps that tolerance at the CALL SITE
  // instead, asking `hasEntityWithId` before it enters the `setTables` updater.
  //
  // Message and `details` parity with `applyDeleteTable` below — same entity,
  // same address, so the same NOT_FOUND wording. (NOT with `applyUpdateField`'s
  // unquoted `Table <id> not found`, which keeps parity with `applyAddField`
  // instead. Each op matches its own file's siblings; the two conventions are
  // both load-bearing in tests and neither is worth churning the other for.)
  if (!hasEntityWithId(state.tables, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Table with id "${op.id}" not found`, { id: op.id });
  }

  return {
    ...state,
    tables: state.tables.map((t) => (t.id === op.id ? { ...t, ...op.updates } : t)),
  };
}

export function applyDeleteTable<S extends TablesSlice & RelationshipsSlice>(
  state: S,
  op: OpOf<"deleteTable">,
): S {
  // DEVIATION (deliberate): the core ALWAYS throws NOT_FOUND. The GUI has no
  // explicit guard, so its behaviour depends on the flag
  // (DiagramContextProvider.jsx deleteTable):
  //   - addToHistory: true  (what the wire always sends) -> TypeError off
  //     `deletedTable.name` while building the undo entry.
  //   - addToHistory: false -> SILENT no-op (both filters match nothing).
  // Neither is intentional behaviour, and the core keeps no history to make
  // the distinction meaningful, so an unaddressable delete is an error here.
  //
  // Same predicate as `applyUpdateTable` above: the cascade below is extra WORK,
  // not an extra precondition, so the two accept exactly the same ids.
  if (!hasEntityWithId(state.tables, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Table with id "${op.id}" not found`, { id: op.id });
  }

  return {
    ...state,
    // Cascade: every relationship touching the table on either end goes too.
    relationships: state.relationships.filter(
      (r) => !(r.startTableId === op.id || r.endTableId === op.id),
    ),
    tables: state.tables.filter((t) => t.id !== op.id),
  };
}
