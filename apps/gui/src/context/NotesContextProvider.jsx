import { useState, useCallback, useRef, useEffect } from "react";
import {
  DiagramCoreError,
  applyAddNote,
  applyDeleteNote,
  applyUpdateNote,
} from "@drawdb-mcp/diagram-core";
import { Action, ObjectType } from "../data/constants";
import { useUndoRedo, useTransform, useSelect } from "../hooks";
import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { coreDepsAtPan, reservedIndexSlice } from "../utils/diagramCore";
import { submitOp } from "../sync/opQueue";
import { submitDerivedCollection } from "../sync/ops";
import { syncCommittedCollection } from "../sync/committedCollections";
import { guardMutations } from "../sync/editGuard";
import { NotesContext } from "./NotesContext";

/**
 * Everything on this context that WRITES the document, gated by the read-only
 * gate (../sync/editGuard.js). `setNotes` is in the list because the
 * document-level user paths - import, clear, open, version restore - go through
 * it and nothing else.
 */
const MUTATIONS = ["setNotes", "addNote", "updateNote", "deleteNote"];

export default function NotesContextProvider({ children }) {
  const { t } = useTranslation();
  const [notes, setNotes] = useState([]);
  const { transform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { selectedElement, setSelectedElement } = useSelect();

  // Next available numeric id, advanced SYNCHRONOUSLY so two adds inside one
  // React batch (e.g. parallel MCP add_note calls) cannot collide, and
  // re-synced from state on every commit so external mutations (import,
  // delete) don't drift. See `reservedIndexSlice` for why core cannot derive
  // the id from the live array here.
  const nextIdRef = useRef(0);
  useEffect(() => {
    nextIdRef.current = notes.length;
  }, [notes]);

  // Same idea one level up: keep the submit layer's view of `notes` tied to
  // what the editor committed - see sync/committedCollections.js.
  useEffect(() => syncCommittedCollection("notes", notes), [notes]);

  /**
   * @param data                        `null` -> build a default note; an entity -> insert THAT
   *                                    entity at `data.id`, re-packing the index ids.
   * @param addToHistory                push an undo entry.
   * @param options.requireAppendIndex  enforce `data.id === <next index>` before touching state.
   *
   * Same two-callers-one-argument problem as areas, same resolution — the full
   * argument (why the guard is opt-in, why the oracle is `nextIdRef` rather than
   * the rendered array, and why the throw must precede any `setState`) is
   * written out once in ./AreasContextProvider.jsx.
   */
  const addNote = (data, addToHistory = true, { requireAppendIndex = false } = {}) => {
    let createdNote;
    if (data) {
      if (requireAppendIndex && data.id !== nextIdRef.current) {
        throw new DiagramCoreError(
          "VALIDATION",
          `addNote with data must carry the next index as its id: expected ${nextIdRef.current}, got ${data.id}`,
          { expected: nextIdRef.current, actual: data.id },
        );
      }
      // Insert a ready-made note at `data.id` and re-pack the index ids: an
      // undo/redo restore, a paste/duplicate, or a materialized remote push.
      createdNote = data;
      nextIdRef.current += 1;
      setNotes((prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((t, i) => ({ ...t, id: i }));
      });
      // Splice-at-index + re-pack is not an op, so the backend gets the
      // resulting ARRAY. DERIVED, so repeated restores in one tick compose;
      // never computed from inside the updater above.
      submitDerivedCollection("notes", (prev) => {
        const temp = prev.slice();
        temp.splice(data.id, 0, data);
        return temp.map((n, i) => ({ ...n, id: i }));
      });
    } else {
      // The default note (index id, `note_<id>`, size, theme, pan-relative
      // position) is built by diagram-core; the append stays a functional
      // setState.
      const id = nextIdRef.current;
      nextIdRef.current = id + 1;
      createdNote = applyAddNote(
        { notes: reservedIndexSlice(id) },
        { type: "addNote", data: null },
        coreDepsAtPan(transform.pan),
      ).result;
      setNotes((prev) => [...prev, createdNote]);
      // MATERIALIZED add carrying the exact note that was committed. NOT built
      // from `reservedIndexSlice`: that stand-in's length runs AHEAD of the
      // committed collection mid-batch, and the backend rejects an `addNote`
      // whose id is not the next index. `createdNote.id` is the id the GUI
      // actually used, and ops commit in submission order, so the backend's
      // length has always caught up by the time each one lands.
      submitOp({ type: "addNote", data: createdNote });
    }
    if (addToHistory) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.ADD,
          element: ObjectType.NOTE,
          // The note that was created, so REDO restores THIS note (content,
          // position, size, colour) rather than the default one `addNote(null)`
          // would build. Full argument in ./AreasContextProvider.jsx.
          data: createdNote,
          message: t("add_note"),
        },
      ]);
      setRedoStack([]);
    }
    return createdNote;
  };

  const deleteNote = (id, addToHistory = true) => {
    if (addToHistory) {
      Toast.success(t("note_deleted"));
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.DELETE,
          element: ObjectType.NOTE,
          data: notes[id],
          message: t("delete_note", { noteTitle: notes[id].title }),
        },
      ]);
      setRedoStack([]);
    }
    // Core owns the removal AND the index-id re-packing that follows it.
    // Validate against the render-time snapshot first: core throws NOT_FOUND
    // and that has to reach the caller, not blow up inside a state updater.
    // (Result discarded - the commit re-runs core against the freshest slice
    // so a concurrent add/update in the same batch is not reverted.)
    const op = { type: "deleteNote", id: String(id) };
    applyDeleteNote({ notes }, op);
    setNotes((prev) =>
      // Tolerant here: a concurrent delete may already have removed it
      // between validation and commit, which was the old filter's silent
      // no-op rather than a render-killing throw.
      prev.some((e) => e.id === id) ? applyDeleteNote({ notes: prev }, op).notes : prev,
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

  const updateNote = useCallback((id, values) => {
    setNotes((prev) =>
      // The existence guard stays here: core throws NOT_FOUND on an unknown
      // id, whereas the GUI's updateNote has always been a silent no-op - and
      // a throw inside a state updater would take down the render instead of
      // surfacing to the caller.
      prev.some((n) => n.id === id)
        ? applyUpdateNote({ notes: prev }, { type: "updateNote", id: String(id), updates: values })
            .notes
        : prev,
    );
    submitOp({ type: "updateNote", id: String(id), updates: values });
  }, []);

  return (
    <NotesContext.Provider
      value={guardMutations(
        // `addNote` closes over `nextIdRef`, and the rule assumes any
        // function handed a ref-capturing closure may READ the ref during
        // render. `guardMutations` only copies the object and re-wraps the
        // listed keys - it never calls them - so nothing is read here.
        // eslint-disable-next-line react-hooks/refs
        {
          notes,
          setNotes,
          updateNote,
          addNote,
          deleteNote,
          notesCount: notes.length,
        },
        MUTATIONS,
      )}
    >
      {children}
    </NotesContext.Provider>
  );
}
