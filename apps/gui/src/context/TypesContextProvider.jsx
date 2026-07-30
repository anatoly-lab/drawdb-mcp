import { useState, useCallback, useEffect } from "react";
import { Action, ObjectType } from "../data/constants";
import { useUndoRedo } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import {
  applyAddType,
  applyDeleteType,
  applyUpdateType,
  hasEntityWithId,
} from "@drawdb-mcp/diagram-core";
import { coreDeps, replayingIds } from "../utils/diagramCore";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";
import { guardMutations } from "../sync/editGuard";
import { TypesContext } from "./TypesContext";

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setTypes` is in the list because the
 * document-level user paths - import, clear, open, version restore - go through
 * it and nothing else.
 */
const MUTATIONS = ["setTypes", "addType", "updateType", "deleteType"];

export default function TypesContextProvider({ children }) {
  const { t } = useTranslation();
  const [types, setTypes] = useState([]);
  const { setUndoStack, setRedoStack } = useUndoRedo();

  // Keep the submit layer's view of `types` tied to what the editor committed
  // - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("types", types), [types]);

  // `data`, when provided, is an undo/redo restore payload of the shape
  // { index, type } - the type object (with its original nanoid id) is
  // re-inserted at its original position.
  const addType = (data, addToHistory = true) => {
    let createdType;
    if (data) {
      createdType = data.type;
      setTypes((prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.type);
        return temp;
      });
      // Splice-at-index is not an op, so the backend gets the resulting ARRAY.
      // DERIVED, so repeated restores in one tick compose; never computed from
      // inside the updater above.
      submitDerivedCollection("types", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.type);
        return temp;
      });
    } else {
      // The default type (nanoid id, `type_<count>` name, empty fields and
      // comment) is built by diagram-core; the append stays a functional
      // setState.
      createdType = applyAddType({ types }, { type: "addType", data: null }, coreDeps).result;
      setTypes((prev) => [...prev, createdType]);
      // MATERIALIZED add: the exact type the GUI committed, id included.
      submitOp({ type: "addType", data: createdType });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.TYPE,
          data: {
            index: data?.index ?? types.length,
            type: createdType,
          },
          message: t("add_type"),
        },
      ]);
      setRedoStack([]);
    }
    return createdType;
  };

  // `id` is normally a nanoid string. Numeric ids are still accepted for
  // legacy index-based callers (e.g. TypeField edits) - same shim upstream
  // keeps. TODO(upstream #710): remove index support once all callers pass ids.
  const deleteType = (id, addToHistory = true) => {
    const deletedTypeIndex = types.findIndex((e, i) =>
      typeof id === "number" ? i === id : e.id === id,
    );
    if (addToHistory) {
      Toast.success(t("type_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.TYPE,
          data: {
            index: deletedTypeIndex,
            type: types[deletedTypeIndex],
          },
          message: t("delete_type", {
            typeName: types[deletedTypeIndex].name,
          }),
        },
      ]);
      setRedoStack([]);
    }
    if (typeof id === "number") {
      // UI-only legacy index shim - core is string-id only by design.
      setTypes((prev) => prev.filter((e, i) => i !== id));
      // ...and nothing on the wire can express "delete by index", so the
      // backend gets the resulting ARRAY instead.
      submitDerivedCollection("types", (prev) => prev.filter((e, i) => i !== id));
    } else {
      // Validate against the render-time snapshot first: core throws
      // NOT_FOUND and that has to reach the caller, not blow up inside a
      // state updater. (Result discarded - the commit re-runs core against
      // the freshest slice so a concurrent add/update in the same batch is
      // not reverted.)
      const op = { type: "deleteType", id };
      applyDeleteType({ types }, op);
      setTypes((prev) =>
        // Tolerant here: a concurrent delete may already have removed it
        // between validation and commit, which was the old filter's silent
        // no-op rather than a render-killing throw. Same `hasEntityWithId`
        // core's `applyDeleteType` gates on.
        hasEntityWithId(prev, id) ? applyDeleteType({ types: prev }, op).types : prev,
      );
      submitOp(op);
    }
  };

  const updateType = useCallback(
    (id, values) => {
      if (typeof id === "number") {
        // UI-only legacy index shim - core is string-id only by design, so the
        // index branch keeps its own map (and, like today, no field-id
        // back-fill).
        setTypes((prev) =>
          prev.map((item, index) => (index === id ? { ...item, ...values } : item)),
        );
        // Nothing on the wire can address a type by index, so the backend gets
        // the resulting ARRAY instead.
        submitDerivedCollection("types", (prev) =>
          prev.map((item, index) => (index === id ? { ...item, ...values } : item)),
        );
        return;
      }
      // STRING-ID BRANCH — the only one that reaches core, which is why core's
      // NOT_FOUND guard cannot break the index shim above.
      //
      // `applyUpdateType` mints nanoids for incoming type fields that lack one,
      // and this call has to live inside the updater (React may re-run it). A
      // pinned, replaying generator keeps the updater pure across React's
      // repeat invocations.
      const generateId = replayingIds();
      const op = { type: "updateType", id, updates: values };
      setTypes((prev) => {
        // Tolerant, same shape as DiagramContextProvider's `updateTable`: core
        // REJECTS an unknown id (so `update_type` cannot report success for a
        // typo) and a throw inside a state updater kills the render. In-updater
        // rather than pre-validated because `useTypeHandlers.js` checks nothing
        // — an `add_type` push and the `update_type` push for that same type can
        // land in one React batch, where `prev` has it and a render snapshot
        // does not. `hasEntityWithId` is core's own accept condition.
        if (!hasEntityWithId(prev, id)) return prev;
        generateId.rewind();
        return applyUpdateType({ types: prev }, op, { ...coreDeps, generateId }).types;
      });
      if (values?.fields) {
        // A `fields` update makes the backend mint its OWN ids for fields that
        // arrive without one, and those cannot be made to match the ids this
        // generator just replayed. So ship the resulting ARRAY (which already
        // carries them) rather than the op.
        submitDerivedCollection("types", (prev) => {
          // Guarded for a DIFFERENT failure than the updater above: `derive` runs
          // SYNCHRONOUSLY inside `deriveCommittedCollection`, so a throw here
          // escapes `updateType` to whoever called it — a side-panel blur, or
          // ControlPanel's undo/redo mid-replay, aborting the rest of the replay.
          // Returning the chain's array unchanged is the right no-op for a SET:
          // it still states "the collection is exactly this", which is true.
          if (!hasEntityWithId(prev, id)) return prev;
          generateId.rewind();
          return applyUpdateType({ types: prev }, op, { ...coreDeps, generateId }).types;
        });
      } else {
        submitOp(op);
      }
    },
    // No dependency on `types`: every branch above derives from the submit
    // layer's chained value (sync/committedCollections.js), not from a render
    // snapshot, so the callback identity stays stable as it always was.
    [],
  );

  return (
    <TypesContext.Provider
      value={guardMutations(
        {
          types,
          setTypes,
          addType,
          updateType,
          deleteType,
          typesCount: types.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </TypesContext.Provider>
  );
}
