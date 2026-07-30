import { Toast } from "@douyinfe/semi-ui";
import { useState, useCallback, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  DiagramCoreError,
  applyAddArea,
  applyDeleteArea,
  applyUpdateArea,
} from "@drawdb-mcp/diagram-core";
import { Action, ObjectType } from "../data/constants";
import { useSelect, useTransform, useUndoRedo } from "../hooks";
import { coreDepsAtPan, reservedIndexSlice } from "../utils/diagramCore";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";
import { guardMutations } from "../sync/editGuard";
import { AreasContext } from "./AreasContext";

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setAreas` is in the list because the
 * document-level user paths - import, clear, open, version restore - go through
 * it and nothing else.
 */
const MUTATIONS = ["setAreas", "addArea", "updateArea", "deleteArea"];

export default function AreasContextProvider({ children }) {
  const { t } = useTranslation();
  const [areas, setAreas] = useState([]);
  const { transform } = useTransform();
  const { selectedElement, setSelectedElement } = useSelect();
  const { setUndoStack, setRedoStack } = useUndoRedo();

  // Next available numeric id, advanced SYNCHRONOUSLY so two adds inside one
  // React batch (e.g. parallel MCP add_area calls) cannot collide, and
  // re-synced from state on every commit so external mutations (import,
  // delete) don't drift. See `reservedIndexSlice` for why core cannot derive
  // the id from the live array here.
  const nextIdRef = useRef(0);
  useEffect(() => {
    nextIdRef.current = areas.length;
  }, [areas]);

  // Same idea one level up: keep the submit layer's view of `areas` tied to
  // what the editor committed - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("areas", areas), [areas]);

  /**
   * @param data                        `null` -> build a default area; an entity -> insert THAT
   *                                    entity at `data.id`, re-packing the index ids.
   * @param addToHistory                push an undo entry.
   * @param options.requireAppendIndex  enforce `data.id === <next index>` before touching state.
   *
   * ## Why the guard is opt-in, and why it lives HERE
   *
   * The `data` branch serves two callers that mean different things by the same
   * argument, and no property of `data` tells them apart:
   *
   *   - an UNDO/REDO restore (ControlPanel) re-inserts a deleted area at its
   *     RECORDED index, which after the delete's re-pack is strictly BELOW the
   *     next index — splicing there is the whole point, and a "must append"
   *     guard would break every undo of an area deletion;
   *   - a REMOTE PUSH (the backend's add_area tool, via useAreaHandlers) is a
   *     materialized APPEND, and an id that is not the next index would silently
   *     shift every area after it and desync the two sides.
   *
   * So the remote caller asks for the check explicitly.
   *
   * THE ORACLE IS `nextIdRef`, NOT `areas`. The obvious check — compare against
   * the rendered `areas.length` — is wrong for the case that matters: two
   * materialized pushes landing in ONE React batch both see the pre-batch array,
   * so the second is false-rejected even though the commit path (splice into
   * `prev` + the synchronous ref advance below) would have placed it correctly.
   * `nextIdRef` is the counter the ids are minted from and it advances
   * synchronously, so it is the only oracle that agrees with the commit.
   *
   * THE THROW IS BEFORE ANY `setState`. A throw from inside an updater takes
   * down the render instead of reaching the caller (and therefore the MCP
   * client); raising it here lets it travel back over the wire as a rejected
   * push.
   */
  const addArea = (data, addToHistory = true, { requireAppendIndex = false } = {}) => {
    let createdArea;
    if (data) {
      if (requireAppendIndex && data.id !== nextIdRef.current) {
        throw new DiagramCoreError(
          "VALIDATION",
          `addArea with data must carry the next index as its id: expected ${nextIdRef.current}, got ${data.id}`,
          { expected: nextIdRef.current, actual: data.id },
        );
      }
      // Insert a ready-made area at `data.id` and re-pack the index ids: an
      // undo/redo restore, a paste/duplicate, or a materialized remote push.
      createdArea = data;
      nextIdRef.current += 1;
      setAreas((prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((t, i) => ({ ...t, id: i }));
      });
      // Splice-at-index + re-pack is not an op, so the backend gets the
      // resulting ARRAY. DERIVED, so repeated restores in one tick compose;
      // never computed from inside the updater above.
      submitDerivedCollection("areas", (prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((a, i) => ({ ...a, id: i }));
      });
    } else {
      // The default area (index id, `area_<id>`, size, colour, pan-relative
      // position) is built by diagram-core; the append stays a functional
      // setState.
      const id = nextIdRef.current;
      nextIdRef.current = id + 1;
      createdArea = applyAddArea(
        { areas: reservedIndexSlice(id) },
        { type: "addArea", data: null },
        coreDepsAtPan(transform.pan),
      ).result;
      setAreas((prev) => [...prev, createdArea]);
      // MATERIALIZED add carrying the exact area that was committed. NOT built
      // from `reservedIndexSlice`: that stand-in's length runs AHEAD of the
      // committed collection mid-batch, and the backend rejects an `addArea`
      // whose id is not the next index. `createdArea.id` is the id the GUI
      // actually used, and ops commit in submission order, so the backend's
      // length has always caught up by the time each one lands.
      submitOp({ type: "addArea", data: createdArea });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.AREA,
          // THE ENTITY THAT WAS CREATED, so REDO can re-add THIS area instead of
          // a fresh default one. Entries used to carry no `data` at all, which
          // left ControlPanel's redo calling `addArea(null)` — a brand new area
          // at the current pan with a generated name, silently replacing
          // whatever the user had renamed, moved, resized or recoloured before
          // undoing. Mirrors what ./DiagramContextProvider.jsx has always
          // recorded for tables (`{ table, index }`); an area's `id` IS its
          // index, so the entity alone carries both halves, and it is the shape
          // this `addArea`'s `data` branch and the DELETE entries below already
          // use.
          data: createdArea,
          message: t("add_area"),
        },
      ]);
      setRedoStack([]);
    }
    return createdArea;
  };

  const deleteArea = (id, addToHistory = true) => {
    if (addToHistory) {
      Toast.success(t("area_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.AREA,
          data: areas[id],
          message: t("delete_area", { areaName: areas[id].name }),
        },
      ]);
      setRedoStack([]);
    }
    // Core owns the removal AND the index-id re-packing that follows it.
    // Validate against the render-time snapshot first: core throws NOT_FOUND
    // and that has to reach the caller, not blow up inside a state updater.
    // (Result discarded - the commit re-runs core against the freshest slice
    // so a concurrent add/update in the same batch is not reverted.)
    const op = { type: "deleteArea", id: String(id) };
    applyDeleteArea({ areas }, op);
    setAreas((prev) =>
      // Tolerant here: a concurrent delete may already have removed it
      // between validation and commit, which was the old filter's silent
      // no-op rather than a render-killing throw.
      prev.some((e) => e.id === id) ? applyDeleteArea({ areas: prev }, op).areas : prev,
    );
    // The core re-packs the index ids on its side too, so one op is enough.
    submitOp(op);
    if (id === selectedElement.id) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.NONE,
        id: -1,
        open: false,
      }));
    }
  };

  const updateArea = useCallback((id, values) => {
    setAreas((prev) =>
      // The existence guard stays here: core throws NOT_FOUND on an unknown
      // id, whereas the GUI's updateArea has always been a silent no-op - and
      // a throw inside a state updater would take down the render instead of
      // surfacing to the caller.
      prev.some((a) => a.id === id)
        ? applyUpdateArea({ areas: prev }, { type: "updateArea", id: String(id), updates: values })
            .areas
        : prev,
    );
    submitOp({ type: "updateArea", id: String(id), updates: values });
  }, []);

  return (
    <AreasContext.Provider
      value={guardMutations(
        // `addArea` closes over `nextIdRef`, and the rule assumes any
        // function handed a ref-capturing closure may READ the ref during
        // render. `guardMutations` only copies the object and re-wraps the
        // listed keys - it never calls them - so nothing is read here.
        // eslint-disable-next-line react-hooks/refs
        {
          areas,
          setAreas,
          updateArea,
          addArea,
          deleteArea,
          areasCount: areas.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </AreasContext.Provider>
  );
}
