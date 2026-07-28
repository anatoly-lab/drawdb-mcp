// Same id model as areas. Parity source:
// apps/gui/src/context/NotesContextProvider.jsx +
// apps/gui/src/remote-control/handlers/useNoteHandlers.js

import { describe, expect, it } from "vitest";

import {
  applyAddNote,
  applyOp,
  createEmptyState,
  DiagramCoreError,
  resolveDeps,
} from "../src/index.js";
import type { DrawDBNote } from "../src/index.js";
import { expectNoMutation, stateWith, testDeps } from "./helpers.js";

function note(id: number, overrides: Partial<DrawDBNote> = {}): DrawDBNote {
  return { id, title: `note_${id}`, content: "", x: 0, y: 0, ...overrides };
}

describe("addNote", () => {
  it("creates the GUI default note (width 180, height 88, y offset by half the height)", () => {
    const { state: next, result } = applyOp(
      createEmptyState(),
      { type: "addNote", data: null },
      testDeps({ pan: { x: 50, y: 100 } }),
    );

    expect(result).toMatchObject({
      id: 0,
      title: "note_0",
      content: "",
      x: 50,
      y: 56, // pan.y - height / 2
      height: 88,
      width: 180,
      color: "#fcf7ac",
      locked: false,
    });
    expect(next.notes).toEqual([result]);
  });

  it("appends non-null data VERBATIM when its id is the next index", () => {
    const materialized = note(2, { title: "todo", content: "later", x: 3, y: 4 });
    const { state: next, result } = applyOp(
      stateWith({ notes: [note(0), note(1)] }),
      { type: "addNote", data: materialized },
      testDeps(),
    );

    expect(result).toEqual(materialized);
    expect(next.notes.at(-1)).toBe(result);
    expect(next.notes.map((n) => n.id)).toEqual([0, 1, 2]);
  });

  it("stores the caller's own object when called directly (no zod rebuild)", () => {
    const materialized = note(0);
    const { result } = applyAddNote(
      createEmptyState(),
      { type: "addNote", data: materialized },
      resolveDeps(testDeps()),
    );
    expect(result).toBe(materialized);
  });

  it.each([
    ["too low", 0],
    ["too high", 3],
  ])("REJECTS non-null data whose id is %s (index ids must stay packed)", (_label, id) => {
    const state = stateWith({ notes: [note(0), note(1)] });
    expect(() => applyOp(state, { type: "addNote", data: note(id) }, testDeps())).toThrow(
      DiagramCoreError,
    );
    expect(() => applyOp(state, { type: "addNote", data: note(id) }, testDeps())).toThrow(
      `expected 2, got ${id}`,
    );
  });

  it("keeps the delete re-pack invariant after a materialized append", () => {
    let state = stateWith({ notes: [note(0, { title: "a" }), note(1, { title: "b" })] });
    state = applyOp(state, { type: "addNote", data: note(2, { title: "c" }) }, testDeps()).state;
    state = applyOp(state, { type: "deleteNote", id: "1" }).state;

    expect(state.notes.map((n) => [n.id, n.title])).toEqual([
      [0, "a"],
      [1, "c"],
    ]);
  });
});

describe("updateNote", () => {
  it("parseInts the wire id", () => {
    const state = stateWith({ notes: [note(0), note(1)] });
    const { state: next } = applyOp(state, {
      type: "updateNote",
      id: "1",
      updates: { title: "why", content: "because" },
    });
    expect(next.notes[1]).toMatchObject({ id: 1, title: "why", content: "because" });
  });

  it("throws NOT_FOUND quoting the ORIGINAL string id", () => {
    expect(() =>
      applyOp(stateWith({ notes: [note(0)] }), { type: "updateNote", id: "4", updates: {} }),
    ).toThrow('Note with id "4" not found');
  });
});

describe("deleteNote", () => {
  it("REASSIGNS ids after the removal", () => {
    const state = stateWith({
      notes: [note(0, { title: "a" }), note(1, { title: "b" }), note(2, { title: "c" })],
    });
    const { state: next } = applyOp(state, { type: "deleteNote", id: "1" });
    expect(next.notes.map((n) => [n.id, n.title])).toEqual([
      [0, "a"],
      [1, "c"],
    ]);
  });

  it("throws NOT_FOUND for an unknown id", () => {
    expect(() => applyOp(stateWith({ notes: [note(0)] }), { type: "deleteNote", id: "3" })).toThrow(
      'Note with id "3" not found',
    );
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ notes: [note(0), note(1)] });
    expectNoMutation(state, () => applyOp(state, { type: "deleteNote", id: "0" }));
  });
});
