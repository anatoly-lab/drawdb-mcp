import { useState, useCallback, useEffect } from "react";
import { Action, ObjectType } from "../data/constants";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { useUndoRedo } from "../hooks";
import {
  applyAddEnum,
  applyDeleteEnum,
  applyUpdateEnum,
  hasEntityWithId,
} from "@drawdb-mcp/diagram-core";
import { coreDeps } from "../utils/diagramCore";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";
import { guardMutations } from "../sync/editGuard";
import { EnumsContext } from "./EnumsContext";

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setEnums` is in the list because the
 * document-level user paths - import, clear, open, version restore - go through
 * it and nothing else.
 */
const MUTATIONS = ["setEnums", "addEnum", "updateEnum", "deleteEnum"];

export default function EnumsContextProvider({ children }) {
  const { t } = useTranslation();
  const [enums, setEnums] = useState([]);
  const { setUndoStack, setRedoStack } = useUndoRedo();

  // Keep the submit layer's view of `enums` tied to what the editor committed
  // - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("enums", enums), [enums]);

  // `data`, when provided, is an undo/redo restore payload of the shape
  // { index, enum } - the enum object (with its original nanoid id) is
  // re-inserted at its original position.
  const addEnum = (data, addToHistory = true) => {
    let createdEnum;
    if (data) {
      createdEnum = data.enum;
      setEnums((prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.enum);
        return temp;
      });
      // Splice-at-index is not an op, so the backend gets the resulting ARRAY.
      // DERIVED, so repeated restores in one tick compose; never computed from
      // inside the updater above.
      submitDerivedCollection("enums", (prev) => {
        const temp = prev.slice();
        temp.splice(data.index, 0, data.enum);
        return temp;
      });
    } else {
      // The default enum (nanoid id, `enum_<count>` name) is built by
      // diagram-core; the append stays a functional setState.
      createdEnum = applyAddEnum({ enums }, { type: "addEnum", data: null }, coreDeps).result;
      setEnums((prev) => [...prev, createdEnum]);
      // MATERIALIZED add: the exact enum the GUI committed, id included.
      submitOp({ type: "addEnum", data: createdEnum });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.ENUM,
          data: {
            index: data?.index ?? enums.length,
            enum: createdEnum,
          },
          message: t("add_enum"),
        },
      ]);
      setRedoStack([]);
    }
    return createdEnum;
  };

  const deleteEnum = (id, addToHistory = true) => {
    const enumIndex = enums.findIndex((e) => e.id === id);
    if (addToHistory) {
      Toast.success(t("enum_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.ENUM,
          data: {
            index: enumIndex,
            enum: enums[enumIndex],
          },
          message: t("delete_enum", {
            enumName: enums[enumIndex].name,
          }),
        },
      ]);
      setRedoStack([]);
    }
    // Validate against the render-time snapshot first: core throws NOT_FOUND
    // and that has to reach the caller, not blow up inside a state updater.
    // (Result discarded - the commit re-runs core against the freshest slice
    // so a concurrent add/update in the same batch is not reverted.)
    const op = { type: "deleteEnum", id };
    applyDeleteEnum({ enums }, op);
    setEnums((prev) =>
      // Tolerant here: a concurrent delete may already have removed it
      // between validation and commit, which was the old filter's silent
      // no-op rather than a render-killing throw. Same `hasEntityWithId`
      // core's `applyDeleteEnum` gates on.
      hasEntityWithId(prev, id) ? applyDeleteEnum({ enums: prev }, op).enums : prev,
    );
    submitOp(op);
  };

  const updateEnum = useCallback((id, values) => {
    setEnums((prev) =>
      // Tolerant, same shape as DiagramContextProvider's `updateTable`: core
      // REJECTS an unknown id (NOT_FOUND, so `update_enum` cannot report success
      // for a typo) and a throw inside a state updater kills the render instead
      // of reaching a caller. `hasEntityWithId` is core's own accept condition,
      // shared with `applyUpdateEnum`, so the skip cannot drift from it.
      //
      // IN-UPDATER, NOT pre-validated: `useEnumHandlers.js` deliberately checks
      // nothing before calling this, because an `add_enum` push and the
      // `update_enum` push for that same enum can land in ONE React batch —
      // functional updaters compose there, a render snapshot does not. That is
      // the whole reason this guard reads `prev` and not `enums`.
      hasEntityWithId(prev, id)
        ? applyUpdateEnum({ enums: prev }, { type: "updateEnum", id, updates: values }).enums
        : prev,
    );
    submitOp({ type: "updateEnum", id, updates: values });
  }, []);

  return (
    <EnumsContext.Provider
      value={guardMutations(
        {
          enums,
          setEnums,
          addEnum,
          updateEnum,
          deleteEnum,
          enumsCount: enums.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </EnumsContext.Provider>
  );
}
