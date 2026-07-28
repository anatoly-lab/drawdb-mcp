import { useCallback, useLayoutEffect, useRef } from "react";
import { DB } from "../data/constants";
import { useAreas, useDiagram, useEnums, useNotes, useTypes } from "../hooks";

/**
 * Read/write the whole editor document across the five entity contexts.
 *
 * The GUI keeps its document SHARDED — `database`/`tables`/`relationships` in
 * `DiagramContext`, one context each for areas, notes, enums and types — while
 * the sync layer needs it as a single seven-key object in BOTH directions:
 * `readDocument` for the `openDiagram` offer, `writeDocument` for adopting the
 * authoritative state (the `pull` verdict, and the `pullDiagram` repair). This
 * hook is that seam, and nothing else — it does no submitting, no echo
 * suppression and no save-state bookkeeping; `SyncBridge` owns all three.
 *
 * ## Both functions have STABLE identities
 *
 * `SyncBridge` calls them from inside async effect bodies whose dependency
 * arrays must not change on every keystroke: an effect that re-ran per edit
 * would re-run the HANDSHAKE per edit. So the live context values are mirrored
 * into a ref and both callbacks read from it — they therefore always see the
 * LATEST committed values, not the render in which they happened to be
 * created.
 *
 * The mirror is seeded by `useRef`'s initial value (so it is populated from the
 * very first render) and refreshed in a LAYOUT effect, which flushes before any
 * passive effect in the tree — including `SyncBridge`'s. Refs are never written
 * during render (`react-hooks/refs`).
 *
 * ## Normalisation on read
 *
 * The backend's `diagramSchema` requires all seven keys, and the GUI's do not
 * always exist: a Dexie record written before enums/types shipped restores
 * `undefined` into those slices, and `database` can be missing on a legacy
 * record. Every collection therefore defaults to `[]` and `database` to
 * `DB.GENERIC` — which is also `DiagramContext`'s own initial value, so the
 * fallback is not a guess.
 */
export default function useDiagramDocument() {
  const diagram = useDiagram();
  const { areas, setAreas } = useAreas();
  const { notes, setNotes } = useNotes();
  const { enums, setEnums } = useEnums();
  const { types, setTypes } = useTypes();

  const latest = useRef({
    diagram,
    areas,
    notes,
    enums,
    types,
    setAreas,
    setNotes,
    setEnums,
    setTypes,
  });
  useLayoutEffect(() => {
    latest.current = {
      diagram,
      areas,
      notes,
      enums,
      types,
      setAreas,
      setNotes,
      setEnums,
      setTypes,
    };
  });

  const readDocument = useCallback(() => {
    const current = latest.current;
    return {
      database: current.diagram.database ?? DB.GENERIC,
      tables: current.diagram.tables ?? [],
      relationships: current.diagram.relationships ?? [],
      areas: current.areas ?? [],
      notes: current.notes ?? [],
      enums: current.enums ?? [],
      types: current.types ?? [],
    };
  }, []);

  // CALL THIS INSIDE `runAsRemote` (see ./remoteOrigin.js). The raw context
  // setters below do not submit ops today, so the mark is not load-bearing for
  // echo suppression — but an adoption is by definition the backend's own
  // state, and marking it keeps that true if a setter ever grows a submit.
  const writeDocument = useCallback((state) => {
    const current = latest.current;
    // Absolute sets, not functional updaters: this is a whole-document
    // replacement, so there is no previous value worth composing with.
    current.diagram.setDatabase(state.database ?? DB.GENERIC);
    current.diagram.setTables(state.tables ?? []);
    current.diagram.setRelationships(state.relationships ?? []);
    current.setAreas(state.areas ?? []);
    current.setNotes(state.notes ?? []);
    current.setEnums(state.enums ?? []);
    current.setTypes(state.types ?? []);
  }, []);

  return { readDocument, writeDocument };
}
