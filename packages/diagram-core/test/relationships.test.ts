import { describe, expect, it } from "vitest";

import {
  applyOp,
  Cardinality,
  Constraint,
  DiagramCoreError,
  hasEntityWithId,
} from "../src/index.js";
import { expectNoMutation, relationship, stateWith, table } from "./helpers.js";

describe("addRelationship", () => {
  it("appends the backend-built relationship verbatim (single-shot, no data returned)", () => {
    const state = stateWith({ tables: [table("t1"), table("t2")] });
    const data = relationship("r1", {
      cardinality: Cardinality.ONE_TO_MANY,
      updateConstraint: Constraint.CASCADE,
      deleteConstraint: Constraint.SET_NULL,
    });

    const { state: next, result } = applyOp(state, { type: "addRelationship", data });

    expect(result).toBeUndefined();
    expect(next.relationships).toEqual([data]);
  });

  it("APPENDS even with addToHistory:false (the GUI would prepend)", () => {
    // DiagramContextProvider.addRelationship's else-branch does
    // `splice(data.index, 0, data.relationship || data)`; a wire payload has
    // no `index`, and splice(undefined) coerces to 0 — so the GUI would put
    // it FIRST. That is incidental undo/redo plumbing; the core appends.
    const state = stateWith({ relationships: [relationship("r_existing")] });
    const { state: next } = applyOp(state, {
      type: "addRelationship",
      data: relationship("r_new"),
      addToHistory: false,
    });
    expect(next.relationships.map((r) => r.id)).toEqual(["r_existing", "r_new"]);
  });

  it("REJECTS an id that is already taken", () => {
    // Verbatim append + non-idempotent submitOp: a retry must fail cleanly.
    const state = stateWith({ relationships: [relationship("r1")] });
    expect(() => applyOp(state, { type: "addRelationship", data: relationship("r1") })).toThrow(
      'Relationship with id "r1" already exists',
    );
  });

  it("accepts a fresh id", () => {
    const state = stateWith({ relationships: [relationship("r1")] });
    const { state: next } = applyOp(state, {
      type: "addRelationship",
      data: relationship("r2"),
    });
    expect(next.relationships.map((r) => r.id)).toEqual(["r1", "r2"]);
  });

  it("does not validate that the referenced tables/fields exist (GUI parity)", () => {
    const { state: next } = applyOp(stateWith({}), {
      type: "addRelationship",
      data: relationship("r1", { startTableId: "ghost" }),
    });
    expect(next.relationships).toHaveLength(1);
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ relationships: [relationship("r0")] });
    expectNoMutation(state, () =>
      applyOp(state, { type: "addRelationship", data: relationship("r1") }),
    );
  });
});

describe("updateRelationship", () => {
  it("merges updates into the matching relationship", () => {
    const state = stateWith({ relationships: [relationship("r1")] });
    const { state: next } = applyOp(state, {
      type: "updateRelationship",
      id: "r1",
      updates: { cardinality: Cardinality.ONE_TO_ONE, name: "fk_renamed" },
    });
    expect(next.relationships[0]).toMatchObject({ cardinality: "one_to_one", name: "fk_renamed" });
  });

  it("REJECTS an unknown id (the MCP tool must not report success)", () => {
    // Used to be a silent no-op for GUI parity; `update_relationship` then
    // answered "Relationship <id> updated successfully" having changed nothing.
    // The GUI keeps its tolerance at the call site — ../src/apply/relationships.ts.
    const state = stateWith({ relationships: [relationship("r1")] });
    const op = { type: "updateRelationship", id: "ghost", updates: { name: "x" } } as const;
    expect(() => applyOp(state, op)).toThrow(DiagramCoreError);
    // Message parity with deleteRelationship.
    expect(() => applyOp(state, op)).toThrow('Relationship with id "ghost" not found');
    try {
      applyOp(state, op);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DiagramCoreError);
      expect((error as DiagramCoreError).code).toBe("NOT_FOUND");
      expect((error as DiagramCoreError).details).toEqual({ id: "ghost" });
    }
  });

  it("is EXACTLY hasEntityWithId's accept condition", () => {
    // DiagramContextProvider.updateRelationship skips the reducer when the
    // predicate is false, so the two must agree on every id.
    const state = stateWith({ relationships: [relationship("r1")] });
    for (const id of ["r1", "ghost", ""]) {
      const op = { type: "updateRelationship", id, updates: { name: "renamed" } } as const;
      if (hasEntityWithId(state.relationships, id)) {
        expect(applyOp(state, op).state.relationships).not.toEqual(state.relationships);
      } else {
        expect(() => applyOp(state, op)).toThrow(DiagramCoreError);
      }
    }
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ relationships: [relationship("r1")] });
    expectNoMutation(state, () =>
      applyOp(state, { type: "updateRelationship", id: "r1", updates: { name: "renamed" } }),
    );
  });
});

describe("deleteRelationship", () => {
  it("removes only the addressed relationship", () => {
    const state = stateWith({ relationships: [relationship("r1"), relationship("r2")] });
    const { state: next } = applyOp(state, { type: "deleteRelationship", id: "r1" });
    expect(next.relationships.map((r) => r.id)).toEqual(["r2"]);
  });

  it.each([true, false])(
    "throws NOT_FOUND for an unknown id regardless of addToHistory (%s)",
    (addToHistory) => {
      // Two-sided deviation, same as deleteTable: GUI = TypeError with
      // addToHistory:true, SILENT no-op with false. Core always throws.
      expect(() =>
        applyOp(stateWith({ relationships: [relationship("r1")] }), {
          type: "deleteRelationship",
          id: "ghost",
          addToHistory,
        }),
      ).toThrow('Relationship with id "ghost" not found');
    },
  );
});
