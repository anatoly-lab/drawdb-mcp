import { useNotes } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for note commands: addNote / updateNote / deleteNote.
 *
 * Same model as areas: numeric array-index ids on the GUI side, string ids on
 * the wire, hence the `parseInt(params.id, 10)` lookups.
 */
export default function useNoteHandlers() {
  const { notes, addNote, updateNote, deleteNote } = useNotes();

  useServerHandler("addNote", (params) =>
    // Two modes, matching the op: `data: null` creates a default note, a
    // non-null `data` is a MATERIALIZED APPEND. `requireAppendIndex` enforces
    // the wire's contract inside the provider, where `nextIdRef` lives — see
    // ./useAreaHandlers.js for the full argument, including why validating
    // against the rendered array here would false-reject the second of two
    // pushes landing in one React batch.
    addNote(params.data ?? null, params.addToHistory ?? true, { requireAppendIndex: true }),
  );

  useServerHandler("updateNote", (params) => {
    const noteToUpdate = notes.find((n) => n.id === parseInt(params.id, 10));
    if (!noteToUpdate) {
      throw new Error(`Note with id "${params.id}" not found`);
    }
    updateNote(noteToUpdate.id, params.updates);
  });

  useServerHandler("deleteNote", (params) => {
    const noteToDelete = notes.find((n) => n.id === parseInt(params.id, 10));
    if (!noteToDelete) {
      throw new Error(`Note with id "${params.id}" not found`);
    }
    deleteNote(noteToDelete.id, params.addToHistory ?? true);
  });
}
