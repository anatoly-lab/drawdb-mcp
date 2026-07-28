// Areas are the most quirk-laden entity: NUMERIC array-index ids that are
// re-packed on every delete, addressed with STRING ids on the wire.
// Parity source: apps/gui/src/context/AreasContextProvider.jsx +
// apps/gui/src/remote-control/handlers/useAreaHandlers.js

import { describe, expect, it } from "vitest";

import {
  applyAddArea,
  applyOp,
  createEmptyState,
  DiagramCoreError,
  resolveDeps,
} from "../src/index.js";
import type { DrawDBArea } from "../src/index.js";
import { expectNoMutation, stateWith, testDeps } from "./helpers.js";

function area(id: number, overrides: Partial<DrawDBArea> = {}): DrawDBArea {
  return {
    id,
    name: `area_${id}`,
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    color: "#175e7a",
    ...overrides,
  };
}

describe("addArea", () => {
  it("creates the GUI default area with id = current length, centred on the pan", () => {
    const { state: next, result } = applyOp(
      createEmptyState(),
      { type: "addArea", data: null },
      testDeps({ pan: { x: 300, y: 100 } }),
    );

    expect(result).toMatchObject({
      id: 0,
      name: "area_0",
      // AreasContextProvider: `x: transform.pan.x - width / 2`
      x: 200,
      y: 0,
      width: 200,
      height: 200,
      color: "#175e7a",
      locked: false,
    });
    expect(next.areas).toEqual([result]);
  });

  it("keeps ids equal to the array index as areas accumulate", () => {
    let state = createEmptyState();
    state = applyOp(state, { type: "addArea", data: null }).state;
    state = applyOp(state, { type: "addArea", data: null }).state;
    state = applyOp(state, { type: "addArea", data: null }).state;
    expect(state.areas.map((a) => a.id)).toEqual([0, 1, 2]);
  });

  it("appends non-null data VERBATIM when its id is the next index", () => {
    const materialized = area(2, { name: "billing", x: 5, y: 6, color: "#eb9f34" });
    const { state: next, result } = applyOp(
      stateWith({ areas: [area(0), area(1)] }),
      { type: "addArea", data: materialized },
      testDeps(),
    );

    expect(result).toEqual(materialized);
    expect(next.areas.at(-1)).toBe(result);
    expect(next.areas.map((a) => a.id)).toEqual([0, 1, 2]);
  });

  it("stores the caller's own object when called directly (no zod rebuild)", () => {
    const materialized = area(0);
    const { result } = applyAddArea(
      createEmptyState(),
      { type: "addArea", data: materialized },
      resolveDeps(testDeps()),
    );
    expect(result).toBe(materialized);
  });

  it.each([
    ["too low", 0],
    ["too high", 3],
  ])("REJECTS non-null data whose id is %s (index ids must stay packed)", (_label, id) => {
    const state = stateWith({ areas: [area(0), area(1)] });
    expect(() => applyOp(state, { type: "addArea", data: area(id) }, testDeps())).toThrow(
      DiagramCoreError,
    );
    expect(() => applyOp(state, { type: "addArea", data: area(id) }, testDeps())).toThrow(
      `expected 2, got ${id}`,
    );
  });

  it("keeps the delete re-pack invariant after a materialized append", () => {
    let state = stateWith({ areas: [area(0, { name: "a" }), area(1, { name: "b" })] });
    state = applyOp(state, { type: "addArea", data: area(2, { name: "c" }) }, testDeps()).state;
    state = applyOp(state, { type: "deleteArea", id: "0" }).state;

    expect(state.areas.map((a) => [a.id, a.name])).toEqual([
      [0, "b"],
      [1, "c"],
    ]);
  });
});

describe("updateArea", () => {
  it("parseInts the wire id", () => {
    const state = stateWith({ areas: [area(0), area(1)] });
    const { state: next } = applyOp(state, {
      type: "updateArea",
      id: "1",
      updates: { name: "domain", color: "#eb9f34" },
    });
    expect(next.areas[1]).toMatchObject({ id: 1, name: "domain", color: "#eb9f34" });
    expect(next.areas[0]).toEqual(state.areas[0]);
  });

  it("throws NOT_FOUND quoting the ORIGINAL string id", () => {
    expect(() =>
      applyOp(stateWith({ areas: [area(0)] }), { type: "updateArea", id: "7", updates: {} }),
    ).toThrow('Area with id "7" not found');
  });
});

describe("deleteArea", () => {
  it("REASSIGNS ids after the removal (index ids shift down)", () => {
    const state = stateWith({
      areas: [area(0, { name: "a" }), area(1, { name: "b" }), area(2, { name: "c" })],
    });

    const { state: next } = applyOp(state, { type: "deleteArea", id: "0" });

    expect(next.areas.map((a) => [a.id, a.name])).toEqual([
      [0, "b"],
      [1, "c"],
    ]);
  });

  it("hands the freed index to the next added area", () => {
    let state = stateWith({ areas: [area(0), area(1)] });
    state = applyOp(state, { type: "deleteArea", id: "0" }).state;
    const { state: next, result } = applyOp(state, { type: "addArea", data: null });
    expect(result.id).toBe(1);
    expect(next.areas.map((a) => a.id)).toEqual([0, 1]);
  });

  it("throws NOT_FOUND for an unknown id", () => {
    expect(() => applyOp(stateWith({ areas: [area(0)] }), { type: "deleteArea", id: "9" })).toThrow(
      'Area with id "9" not found',
    );
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ areas: [area(0), area(1)] });
    expectNoMutation(state, () => applyOp(state, { type: "deleteArea", id: "0" }));
  });
});
