import { describe, expect, it } from "vitest";

import {
  applyAddTable,
  applyOp,
  createEmptyState,
  DB,
  DiagramCoreError,
  resolveDeps,
  selectTable,
} from "../src/index.js";
import { expectNoMutation, field, relationship, stateWith, table, testDeps } from "./helpers.js";

describe("addTable", () => {
  it("creates the GUI's default table (nanoid name, default id field, blue)", () => {
    const state = createEmptyState();
    const { state: next, result } = applyOp(state, { type: "addTable", data: null }, testDeps());

    // Id order matters: DiagramContextProvider takes the table's nanoid first,
    // then the default field's.
    expect(result.id).toBe("id1");
    expect(result.name).toBe("table_id1");
    expect(result.fields).toHaveLength(1);
    expect(result.fields[0]).toMatchObject({
      id: "id2",
      name: "id",
      type: "INT", // generic database
      primary: true,
      notNull: true,
      increment: true,
      unsigned: true,
    });
    expect(result.color).toBe("#175e7a");
    expect(result.locked).toBe(false);
    expect(next.tables).toEqual([result]);
  });

  it("uses INTEGER for non-generic databases", () => {
    const state = createEmptyState(DB.POSTGRES);
    const { result } = applyOp(state, { type: "addTable", data: null }, testDeps());
    expect(result.fields[0]?.type).toBe("INTEGER");
  });

  it("spawns at the injected pan offset", () => {
    const { result } = applyOp(
      createEmptyState(),
      { type: "addTable", data: null },
      testDeps({ pan: { x: 120, y: -40 } }),
    );
    expect([result.x, result.y]).toEqual([120, -40]);
  });

  it("appends non-null data VERBATIM, minting nothing", () => {
    const materialized = table("t_given", {
      name: "orders",
      x: 7,
      y: 9,
      fields: [field("f_given", { name: "sku" })],
    });
    const deps = testDeps();
    const { state: next, result } = applyOp(
      stateWith({ tables: [table("t1")] }),
      { type: "addTable", data: materialized },
      deps,
    );

    // No default table, no default field, no generated ids: the entity that
    // lands is the one that was handed over.
    expect(result).toEqual(materialized);
    expect(next.tables.map((t) => t.id)).toEqual(["t1", "t_given"]);
    // The id factory was not touched — the next default add still gets id1.
    expect(applyOp(next, { type: "addTable", data: null }, deps).result.id).toBe("id1");
  });

  it("returns the very object it stored (result identity)", () => {
    const { state: next, result } = applyOp(
      createEmptyState(),
      { type: "addTable", data: table("t_given") },
      testDeps(),
    );
    expect(next.tables.at(-1)).toBe(result);
  });

  it("stores the caller's own object when called directly (no zod rebuild)", () => {
    // `applyOp` re-parses the op, so identity with the CALLER's object is only
    // observable on the direct entry point the GUI contexts use.
    const materialized = table("t_given");
    const { result } = applyAddTable(
      createEmptyState(),
      { type: "addTable", data: materialized },
      resolveDeps(testDeps()),
    );
    expect(result).toBe(materialized);
  });

  it("REJECTS a materialized add whose id is already taken", () => {
    // submitOp is not idempotent: a retry must fail cleanly, not duplicate.
    const state = stateWith({ tables: [table("t1")] });
    expect(() =>
      applyOp(state, { type: "addTable", data: table("t1", { name: "retry" }) }, testDeps()),
    ).toThrow(DiagramCoreError);
    expect(() => applyOp(state, { type: "addTable", data: table("t1") }, testDeps())).toThrow(
      'Table with id "t1" already exists',
    );
  });

  it("accepts a materialized add with a fresh id", () => {
    const state = stateWith({ tables: [table("t1")] });
    const { state: next } = applyOp(state, { type: "addTable", data: table("t2") }, testDeps());
    expect(next.tables.map((t) => t.id)).toEqual(["t1", "t2"]);
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ tables: [table("t1")] });
    expectNoMutation(state, () => applyOp(state, { type: "addTable", data: null }, testDeps()));
  });
});

describe("updateTable", () => {
  it("merges updates into the matching table", () => {
    const state = stateWith({ tables: [table("t1"), table("t2")] });
    const { state: next } = applyOp(state, {
      type: "updateTable",
      id: "t2",
      updates: { name: "renamed", x: 10 },
    });
    expect(next.tables[1]).toMatchObject({ id: "t2", name: "renamed", x: 10 });
    expect(next.tables[0]).toEqual(state.tables[0]);
  });

  it("is a SILENT no-op for an unknown id (GUI parity: plain map, no guard)", () => {
    const state = stateWith({ tables: [table("t1")] });
    const { state: next } = applyOp(state, {
      type: "updateTable",
      id: "nope",
      updates: { name: "x" },
    });
    expect(next.tables).toEqual(state.tables);
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ tables: [table("t1")] });
    expectNoMutation(state, () =>
      applyOp(state, { type: "updateTable", id: "t1", updates: { name: "renamed" } }),
    );
  });
});

describe("deleteTable", () => {
  it("cascades to every relationship touching the table on either end", () => {
    const state = stateWith({
      tables: [table("t1"), table("t2"), table("t3")],
      relationships: [
        relationship("r_start", { startTableId: "t1", endTableId: "t3" }),
        relationship("r_end", { startTableId: "t3", endTableId: "t1" }),
        relationship("r_other", { startTableId: "t2", endTableId: "t3" }),
      ],
    });

    const { state: next } = applyOp(state, { type: "deleteTable", id: "t1" });

    expect(next.tables.map((t) => t.id)).toEqual(["t2", "t3"]);
    expect(next.relationships.map((r) => r.id)).toEqual(["r_other"]);
  });

  it.each([true, false])(
    "throws NOT_FOUND for an unknown id regardless of addToHistory (%s)",
    (addToHistory) => {
      // DELIBERATE two-sided deviation: with addToHistory:true the GUI dies
      // with a TypeError off `deletedTable.name`; with false it is a SILENT
      // no-op (DiagramContextProvider.jsx deleteTable). The core always
      // throws — history is not its concern.
      const state = stateWith({ tables: [table("t1")] });
      expect(() => applyOp(state, { type: "deleteTable", id: "ghost", addToHistory })).toThrow(
        DiagramCoreError,
      );
      expect(() => applyOp(state, { type: "deleteTable", id: "ghost", addToHistory })).toThrow(
        'Table with id "ghost" not found',
      );
    },
  );

  it("does not mutate the input state", () => {
    const state = stateWith({
      tables: [table("t1")],
      relationships: [relationship("r1", { startTableId: "t1" })],
    });
    expectNoMutation(state, () => applyOp(state, { type: "deleteTable", id: "t1" }));
  });
});

describe("selectTable", () => {
  const state = stateWith({ tables: [table("t1", { name: "users" })] });

  it("finds by id, then by name", () => {
    expect(selectTable(state, { tableId: "t1" }).name).toBe("users");
    expect(selectTable(state, { tableName: "users" }).id).toBe("t1");
  });

  it("throws with the GUI's message", () => {
    expect(() => selectTable(state, { tableName: "ghost" })).toThrow("Table not found: ghost");
  });
});
