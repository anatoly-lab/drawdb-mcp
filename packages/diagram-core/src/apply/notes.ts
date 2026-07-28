// Note ops. GUI parity source:
//   apps/gui/src/context/NotesContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useNoteHandlers.js
//
// Same id model as areas: numeric array-index ids, re-packed on delete,
// addressed with `parseInt`ed strings on the wire.

import { defaultNoteHeight, defaultNoteTheme, noteWidth } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBNote } from "../schemas.js";
import type { NotesSlice } from "../slices.js";

function findNote(state: NotesSlice, wireId: string): DrawDBNote {
  const id = parseInt(wireId, 10);
  const note = state.notes.find((n) => n.id === id);
  if (!note) {
    throw new DiagramCoreError("NOT_FOUND", `Note with id "${wireId}" not found`, { id: wireId });
  }
  return note;
}

export function applyAddNote<S extends NotesSlice>(
  state: S,
  op: OpOf<"addNote">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBNote } {
  // MATERIALIZED ADD: non-null `data` means "append this exact note".
  // GUARDED for the same reason as areas — note ids ARE the array index, so an
  // out-of-line id would corrupt every subsequent lookup and re-pack.
  if (op.data != null) {
    if (op.data.id !== state.notes.length) {
      throw new DiagramCoreError(
        "VALIDATION",
        `addNote with data must carry the next index as its id: expected ${state.notes.length}, got ${op.data.id}`,
        { expected: state.notes.length, actual: op.data.id },
      );
    }
    return { state: { ...state, notes: [...state.notes, op.data] }, result: op.data };
  }

  const id = state.notes.length;
  const height = defaultNoteHeight;
  const note: DrawDBNote = {
    id,
    x: deps.pan.x,
    y: deps.pan.y - height / 2,
    title: `note_${id}`,
    content: "",
    locked: false,
    color: defaultNoteTheme,
    height,
    width: noteWidth,
  };

  return { state: { ...state, notes: [...state.notes, note] }, result: note };
}

export function applyUpdateNote<S extends NotesSlice>(state: S, op: OpOf<"updateNote">): S {
  const note = findNote(state, op.id);
  return {
    ...state,
    notes: state.notes.map((n) => (n.id === note.id ? { ...n, ...op.updates } : n)),
  };
}

export function applyDeleteNote<S extends NotesSlice>(state: S, op: OpOf<"deleteNote">): S {
  const note = findNote(state, op.id);
  return {
    ...state,
    notes: state.notes.filter((n) => n.id !== note.id).map((n, i) => ({ ...n, id: i })),
  };
}
