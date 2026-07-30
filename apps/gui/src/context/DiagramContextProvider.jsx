import { useEffect, useState } from "react";
import {
  applyAddRelationship,
  applyAddTable,
  applyDeleteField,
  applyDeleteRelationship,
  applyDeleteTable,
  applyUpdateField,
  applyUpdateRelationship,
  applyUpdateTable,
  hasEntityWithId,
  hasField,
} from "@drawdb-mcp/diagram-core";
import { Action, DB, ObjectType } from "../data/constants";
import { useTransform, useUndoRedo, useSelect } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { coreDeps, coreDepsAtPan } from "../utils/diagramCore";
import { guardMutations } from "../sync/editGuard";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";
import { DiagramContext } from "./DiagramContext";

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). The raw setters are in the list because the
 * document-level user paths — import, clear, open, version restore,
 * drag-to-reorder — go through them and nothing else.
 */
const MUTATIONS = [
  "setTables",
  "addTable",
  "updateTable",
  "updateField",
  "deleteField",
  "deleteTable",
  "setRelationships",
  "addRelationship",
  "deleteRelationship",
  "updateRelationship",
  "setDatabase",
];

export default function DiagramContextProvider({ children }) {
  const { t } = useTranslation();
  const [database, setDatabase] = useState(DB.GENERIC);
  const [tables, setTables] = useState([]);
  const [relationships, setRelationships] = useState([]);
  const { transform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { selectedElement, setSelectedElement } = useSelect();

  // Keep the submit layer's view of these collections tied to what the editor
  // actually committed - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("tables", tables), [tables]);
  useEffect(() => syncCommittedCollection("relationships", relationships), [relationships]);

  const addTable = (data, addToHistory = true) => {
    if (data) {
      // TOLERANCE, now purely defensive: no caller passes a bare table any
      // more. `duplicate`/`paste` in ControlPanel used to (upstream's bug -
      // `data.table` was `undefined`, which spliced `undefined` into the array),
      // and both now go through that file's `insertTable`, which supplies the
      // `{ table, index }` restore shape; the undo/redo restores and the
      // materialized `addTable` push already did. Kept because the cost of the
      // shape being wrong is not a local crash but a malformed collection
      // submitted to the backend.
      if (data.table == null) return undefined;
      // UI-only: an undo/redo restore (or paste/duplicate) re-inserting a
      // ready-made table at a recorded index. Not expressible as a core op.
      setTables((prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.table);
        return temp;
      });
      // ...so the backend gets the resulting ARRAY instead. DERIVED, so that
      // several restores in one tick compose; never computed from inside the
      // updater above.
      submitDerivedCollection("tables", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.table);
        return temp;
      });
      if (addToHistory) {
        // The two callers that insert a READY-MADE table and want an undo entry
        // for it: the materialized `addTable` push, and ControlPanel's
        // `insertTable` (duplicate / paste), both on the default `true`. The
        // undo/redo restores take this same branch with `false` - replaying
        // history must not push more history.
        setUndoStack((prev) => [
          ...prev,
          {
            data: { table: data.table, index: data.index },
            action: Action.ADD,
            element: ObjectType.TABLE,
            message: t("add_table"),
          },
        ]);
        setRedoStack([]);
      }
      return data.table;
    }

    // The default table (ids, `table_<id>`, INT/INTEGER pk field, colour) is
    // built by diagram-core. Only `.result` is used, and the construction
    // reads nothing but `database` (the id is a nanoid) - so the empty
    // `tables` satisfies the slice type without manufacturing a dependency on
    // the live array. The append below stays a functional setState so batched
    // updates keep composing and `insertedIndex` still comes from the state
    // React is actually committing against.
    const { result: newTable } = applyAddTable(
      { database, tables: [] },
      { type: "addTable", data: null },
      coreDepsAtPan(transform.pan),
    );
    let insertedIndex;
    setTables((prev) => {
      insertedIndex = prev.length;
      return [...prev, newTable];
    });
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          data: { table: newTable, index: insertedIndex },
          action: Action.ADD,
          element: ObjectType.TABLE,
          message: t("add_table"),
        },
      ]);
      setRedoStack([]);
    }
    // MATERIALIZED add: the op carries the exact table the GUI just committed,
    // so the backend appends that entity verbatim instead of minting its own
    // ids, name and position.
    submitOp({ type: "addTable", data: newTable });
    return newTable;
  };

  const deleteTable = (id, addToHistory = true) => {
    if (addToHistory) {
      const rels = relationships.reduce((acc, r) => {
        if (r.startTableId === id || r.endTableId === id) {
          acc.push(r);
        }
        return acc;
      }, []);
      const deletedTable = tables.find((t) => t.id === id);
      const deletedTableIndex = tables.findIndex((t) => t.id === id);
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.TABLE,
          data: {
            table: deletedTable,
            relationship: rels,
            index: deletedTableIndex,
          },
          message: t("delete_table", { tableName: deletedTable.name }),
        },
      ]);
      setRedoStack([]);
      Toast.success(t("table_deleted"));
    }
    // Core owns the removal + the "drop every relationship touching this
    // table" cascade. Validate against the render-time snapshot first (core
    // throws NOT_FOUND, and that has to reach the MCP caller rather than blow
    // up inside a state updater); the two commits below then re-run core
    // against the freshest slice React hands them, so a concurrent edit to
    // the other slice is not reverted.
    const op = { type: "deleteTable", id };
    applyDeleteTable({ tables, relationships }, op);
    // Each half consumes only what it takes from the result, and the cascade
    // is keyed on `op.id` alone, so mixed-freshness slices are safe. `tables`
    // here is the validated snapshot, so this call cannot throw.
    setRelationships(
      (prevR) => applyDeleteTable({ tables, relationships: prevR }, op).relationships,
    );
    setTables((prevT) =>
      // Tolerant: a concurrent delete may already have removed the table
      // between validation and commit, which was the old filter's silent
      // no-op rather than a render-killing throw. Through `hasEntityWithId`,
      // core's own accept condition — the same predicate `applyDeleteTable`
      // gates on, so this cannot skip an id core would have taken.
      hasEntityWithId(prevT, id)
        ? applyDeleteTable({ tables: prevT, relationships }, op).tables
        : prevT,
    );
    // One op for both halves: the core cascades the relationships itself.
    submitOp(op);
    if (id === selectedElement.id) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: null,
        open: false,
      }));
    }
  };

  const updateTable = (id, updatedValues) => {
    setTables((prev) =>
      // Tolerant for exactly the reasons `updateField` below spells out: core
      // REJECTS an unknown id (NOT_FOUND, so `update_table` cannot report
      // success for a typo) and a throw inside a state updater kills the render
      // instead of reaching a caller. `hasEntityWithId` is core's own accept
      // condition (diagram-core's state.ts, shared with `applyUpdateTable`), so
      // this skip cannot drift into refusing an id core would take.
      //
      // IN-UPDATER, not pre-validated against the render snapshot: an `addTable`
      // push and an `updateTable` push for that same table can land in ONE React
      // batch, and `tables` is a render snapshot one commit behind the `prev`
      // this updater is given — so a pre-check would false-reject an id the
      // updater is about to find. Functional updaters compose; snapshots do not.
      // (Same trap `useFieldHandlers.js` documents for `updateField`.)
      //
      // `submitOp` stays UNCONDITIONAL, like `updateField`'s: the backend is the
      // authority, and this guard cannot tell its TWO firing reasons apart — a
      // `prev` that is merely behind (the batched-push case above, where the
      // backend already holds the table) versus an id nothing can address any
      // more (`updateRelationship` below names the concrete instance of that).
      // Only the first is safe to swallow, so neither is. The corollary, same as
      // `updateField`'s: in the second case the op ships, the backend rejects it,
      // and that costs a `pullDiagram` repair and the undo/redo stacks with it
      // (see sync/SyncBridge.jsx). Narrowing the window is the job of whoever
      // recorded the stale address, not of this guard.
      hasEntityWithId(prev, id)
        ? applyUpdateTable({ tables: prev }, { type: "updateTable", id, updates: updatedValues })
            .tables
        : prev,
    );
    submitOp({ type: "updateTable", id, updates: updatedValues });
  };

  const updateField = (tid, fid, updatedValues) => {
    setTables((prev) =>
      // Tolerant, and it has to be: core REJECTS an unknown table/field pair
      // (NOT_FOUND, so a typo'd id cannot pass for a successful MCP write) and
      // a throw inside a state updater kills the render instead of reaching a
      // caller. The GUI's own semantics here has always been "silent no-op" —
      // ControlPanel's enum/type rename undo/redo replays a RECORDED field
      // list (`a.updatedFields`), which can address a field that is no longer
      // there, so the skip is load-bearing, not defensive. Same shape as
      // AreasContextProvider.updateArea / NotesContextProvider.updateNote.
      //
      // `hasField` is the core's own acceptance test (diagram-core's state.ts),
      // NOT a re-implementation of it — applyUpdateField gates on the same
      // predicate, so this cannot drift into skipping a pair core would accept.
      //
      // The `submitOp` below is deliberately UNCONDITIONAL: the backend is the
      // authority, and a skip here means only that this tab's snapshot is
      // behind. The corollary is that the replay case above still ships an op
      // the backend rejects, which costs a `pullDiagram` repair and the undo
      // stacks with it — see sync/SyncBridge.jsx. Narrowing the window is the
      // job of whoever recorded the stale address, not of this guard.
      hasField({ tables: prev }, tid, fid)
        ? applyUpdateField(
            { database, tables: prev },
            { type: "updateField", tableId: tid, fieldId: fid, updates: updatedValues },
            // `coreDeps` keeps applyFieldTypeDefaults at the core's identity
            // default: GUI-originated retypes already write their own `size`
            // (TableField.jsx). The MCP path injects the backfill instead.
            coreDeps,
          ).tables
        : prev,
    );
    // The backend runs `withTypeDefaults` on a retype where the GUI does not.
    // Not a divergence in practice: the GUI's only retype path (TableField's
    // type picker) writes `size` itself, and the enum/type rename cascades
    // pass a custom type name that is absent from `dbToTypes` - both leave
    // `withTypeDefaults` as the identity.
    submitOp({ type: "updateField", tableId: tid, fieldId: fid, updates: updatedValues });
  };

  const deleteField = (field, tid, addToHistory = true) => {
    const { fields, name } = tables.find((t) => t.id === tid);
    if (addToHistory) {
      const rels = relationships.reduce((acc, r) => {
        if (
          (r.startTableId === tid && r.startFieldId === field.id) ||
          (r.endTableId === tid && r.endFieldId === field.id)
        ) {
          acc.push(r);
        }
        return acc;
      }, []);
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.EDIT,
          element: ObjectType.TABLE,
          component: "field_delete",
          tid: tid,
          data: {
            field: field,
            index: fields.findIndex((f) => f.id === field.id),
            relationship: rels,
          },
          message: t("edit_table", {
            tableName: name,
            extra: "[delete field]",
          }),
        },
      ]);
      setRedoStack([]);
    }
    // Core owns the removal + the relationship cascade for this table/field
    // pair. Same shape as deleteTable: validate against the render-time
    // snapshot (core throws NOT_FOUND), then commit each slice through a
    // functional updater so concurrent edits are not reverted. The cascade is
    // keyed on `op.tableId`/`op.fieldId` alone, so mixed-freshness slices are
    // safe.
    const op = { type: "deleteField", tableId: tid, fieldId: field.id };
    applyDeleteField({ tables, relationships }, op);
    // `tables` is the validated snapshot, so this call cannot throw.
    setRelationships(
      (prevR) => applyDeleteField({ tables, relationships: prevR }, op).relationships,
    );
    setTables((prevT) =>
      // Tolerant: a concurrent delete may already have removed the field.
      prevT.find((t) => t.id === tid)?.fields.some((f) => f.id === field.id)
        ? applyDeleteField({ tables: prevT, relationships }, op).tables
        : prevT,
    );
    // One op for both halves: the core cascades the relationships itself.
    submitOp(op);
  };

  const addRelationship = (data, addToHistory = true) => {
    if (addToHistory) {
      let insertedIndex;
      setRelationships((prev) => {
        insertedIndex = prev.length;
        // Skip-on-duplicate: core REJECTS a verbatim append whose id is taken,
        // and a throw inside an updater takes down the render instead of
        // reaching the caller. React may also re-invoke this updater
        // (StrictMode), which would otherwise fail the second pass.
        if (prev.some((r) => r.id === data.id)) return prev;
        return applyAddRelationship({ relationships: prev }, { type: "addRelationship", data })
          .relationships;
      });
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.RELATIONSHIP,
          data: {
            relationship: data,
            index: insertedIndex,
          },
          message: t("add_relationship"),
        },
      ]);
      setRedoStack([]);
      submitOp({ type: "addRelationship", data });
    } else {
      // UI-only undo/redo restore: re-insert at the recorded index. Core
      // deliberately deviates here (it always appends), so this branch is not
      // routed through it - see apply/relationships.ts.
      setRelationships((prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.relationship || data);
        return temp;
      });
      // ...and for the same reason the backend gets the resulting ARRAY.
      // DERIVED: undoing a table deletion restores the cascaded relationships
      // one call at a time, so each SET must build on the previous one.
      submitDerivedCollection("relationships", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.relationship || data);
        return temp;
      });
    }
  };

  const deleteRelationship = (id, addToHistory = true) => {
    if (addToHistory) {
      const relationshipIndex = relationships.findIndex((r) => r.id === id);
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.RELATIONSHIP,
          data: {
            relationship: relationships[relationshipIndex],
            index: relationshipIndex,
          },
          message: t("delete_relationship", {
            refName: relationships[relationshipIndex].name,
          }),
        },
      ]);
      setRedoStack([]);
    }
    // Validate against the render-time snapshot first (core throws
    // NOT_FOUND, and that has to reach the MCP caller rather than blow up
    // inside a state updater); the commit re-runs core against the freshest
    // slice so a concurrent add is not reverted.
    const op = { type: "deleteRelationship", id };
    applyDeleteRelationship({ relationships }, op);
    setRelationships((prev) =>
      // Tolerant: a concurrent delete may already have removed it between
      // validation and commit, which was the old filter's silent no-op. Same
      // `hasEntityWithId` core's `applyDeleteRelationship` gates on.
      hasEntityWithId(prev, id)
        ? applyDeleteRelationship({ relationships: prev }, op).relationships
        : prev,
    );
    submitOp(op);
    if (selectedElement.element === ObjectType.RELATIONSHIP && selectedElement.id === id) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: -1,
        open: false,
      }));
    }
  };

  const updateRelationship = (id, updatedValues) => {
    setRelationships((prev) =>
      // Tolerant, same shape and same reasons as `updateTable` above: core
      // REJECTS an unknown id and a throw from inside a state updater kills the
      // render. The one caller that can reach it with a stale id is
      // ControlPanel's undo/redo, which replays a RECORDED `a.rid` — a
      // relationship the diagram may no longer hold (a table deletion cascades
      // its relationships away without touching the entries that address them).
      // That is the UNADDRESSABLE-ID half of `updateTable`'s corollary, and the
      // half that pays for it: the `submitOp` below still ships, the backend
      // still rejects it, and the repair takes the undo/redo stacks with it.
      hasEntityWithId(prev, id)
        ? applyUpdateRelationship(
            { relationships: prev },
            { type: "updateRelationship", id, updates: updatedValues },
          ).relationships
        : prev,
    );
    submitOp({ type: "updateRelationship", id, updates: updatedValues });
  };

  return (
    <DiagramContext.Provider
      value={guardMutations(
        {
          tables,
          setTables,
          addTable,
          updateTable,
          updateField,
          deleteField,
          deleteTable,
          relationships,
          setRelationships,
          addRelationship,
          deleteRelationship,
          updateRelationship,
          database,
          setDatabase,
          tablesCount: tables.length,
          relationshipsCount: relationships.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </DiagramContext.Provider>
  );
}
