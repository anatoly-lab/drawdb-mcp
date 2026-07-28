import { describe, expect, it } from "vitest";

import {
  applyOp,
  applyOps,
  createEmptyState,
  DB,
  DiagramCoreError,
  ensureEnumIds,
  ensureTypeIds,
  parseOp,
  selectDiagram,
} from "../src/index.js";
import { expectNoMutation, relationship, seqIds, stateWith, table, testDeps } from "./helpers.js";

describe("createEmptyState", () => {
  it("defaults to the GUI's initial database and empty collections", () => {
    expect(createEmptyState()).toEqual({
      database: DB.GENERIC,
      tables: [],
      relationships: [],
      areas: [],
      notes: [],
      enums: [],
      types: [],
    });
    expect(createEmptyState(DB.POSTGRES).database).toBe("postgresql");
  });

  it("selectDiagram returns the whole state (getDiagram parity)", () => {
    const state = stateWith({ tables: [table("t1")] });
    expect(selectDiagram(state)).toEqual(state);
  });
});

describe("setDatabase", () => {
  it("replaces the database without touching anything else and without validating it", () => {
    const state = stateWith({ tables: [table("t1")] });
    const { state: next } = applyOp(state, { type: "setDatabase", database: "postgresql" });
    expect(next.database).toBe("postgresql");
    expect(next.tables).toEqual(state.tables);

    // The GUI's setDatabase is a raw setter — unknown values pass through.
    expect(applyOp(state, { type: "setDatabase", database: "duckdb" }).state.database).toBe(
      "duckdb",
    );
  });
});

describe("importDiagram (clearCurrent default true)", () => {
  const current = stateWith({
    database: "mysql",
    tables: [table("old")],
    relationships: [relationship("r_old")],
    areas: [{ id: 0, name: "old", x: 0, y: 0, width: 1, height: 1, color: "#000" }],
    notes: [{ id: 0, title: "old", content: "", x: 0, y: 0 }],
    enums: [{ id: "e_old", name: "old", values: [] }],
    types: [{ id: "ty_old", name: "old", fields: [] }],
  });

  it("REPLACES every collection; missing keys become empty and database falls back to generic", () => {
    const { state: next } = applyOp(
      current,
      { type: "importDiagram", diagram: { tables: [table("new")] } },
      testDeps(),
    );

    expect(next.database).toBe(DB.GENERIC);
    expect(next.tables.map((t) => t.id)).toEqual(["new"]);
    expect(next.relationships).toEqual([]);
    expect(next.areas).toEqual([]);
    expect(next.notes).toEqual([]);
    expect(next.enums).toEqual([]);
    expect(next.types).toEqual([]);
  });

  it("back-fills nanoid ids on imported enums/types (and their fields)", () => {
    const { state: next } = applyOp(
      current,
      {
        type: "importDiagram",
        diagram: {
          enums: [
            { id: 0, name: "legacy", values: ["a"] },
            { name: "no_id", values: [] },
          ],
          types: [{ name: "addr", fields: [{ name: "street", type: "VARCHAR" }] }],
        },
      },
      testDeps(),
    );

    expect(next.enums.map((e) => e.id)).toEqual(["id1", "id2"]);
    expect(next.types[0]?.id).toBe("id3");
    expect(next.types[0]?.fields[0]?.id).toBe("id4");
  });

  it("keeps imported area/note ids AS-IS (no index re-packing on import)", () => {
    const { state: next } = applyOp(
      current,
      {
        type: "importDiagram",
        diagram: {
          areas: [{ id: 5, name: "gap", x: 0, y: 0, width: 1, height: 1, color: "#000" }],
          notes: [{ id: 9, title: "gap", content: "", x: 0, y: 0 }],
        },
      },
      testDeps(),
    );

    expect(next.areas[0]?.id).toBe(5);
    expect(next.notes[0]?.id).toBe(9);
  });

  it("does not mutate the input state", () => {
    expectNoMutation(current, () =>
      applyOp(current, { type: "importDiagram", diagram: { tables: [] } }, testDeps()),
    );
  });
});

describe("importDiagram (clearCurrent: false)", () => {
  it("only replaces the keys present in the payload", () => {
    const current = stateWith({
      database: "mysql",
      tables: [table("old")],
      relationships: [relationship("r_old")],
      notes: [{ id: 0, title: "keep", content: "", x: 0, y: 0 }],
    });

    const { state: next } = applyOp(
      current,
      {
        type: "importDiagram",
        clearCurrent: false,
        diagram: { tables: [table("new")] },
      },
      testDeps(),
    );

    expect(next.tables.map((t) => t.id)).toEqual(["new"]);
    expect(next.database).toBe("mysql");
    expect(next.relationships).toEqual(current.relationships);
    expect(next.notes).toEqual(current.notes);
  });

  it("treats an EXPLICITLY EMPTY array as a replacement, not as 'absent'", () => {
    // `!== undefined` is the GUI's test — `[]` clears the collection while a
    // missing key preserves it.
    const current = stateWith({
      tables: [table("keep")],
      relationships: [relationship("wipe")],
    });

    const { state: next } = applyOp(
      current,
      { type: "importDiagram", clearCurrent: false, diagram: { relationships: [] } },
      testDeps(),
    );

    expect(next.relationships).toEqual([]);
    expect(next.tables).toEqual(current.tables);
  });

  it("still back-fills ids when enums/types ARE present", () => {
    const { state: next } = applyOp(
      createEmptyState(),
      {
        type: "importDiagram",
        clearCurrent: false,
        diagram: { enums: [{ name: "no_id", values: [] }] },
      },
      testDeps(),
    );
    expect(next.enums[0]).toEqual({ id: "id1", name: "no_id", values: [] });
  });
});

describe("ensureEnumIds / ensureTypeIds", () => {
  it("tolerate null/undefined and preserve existing string ids", () => {
    expect(ensureEnumIds(null, seqIds())).toEqual([]);
    expect(ensureTypeIds(undefined, seqIds())).toEqual([]);

    const kept = { id: "keep", name: "x", values: [] };
    expect(ensureEnumIds([kept], seqIds())[0]).toBe(kept);
  });

  it("regenerate the whole type only when the type OR one of its fields lacks a string id", () => {
    const intact = { id: "t", name: "x", fields: [{ name: "a", type: "INT", id: "f" }] };
    expect(ensureTypeIds([intact], seqIds())[0]).toBe(intact);

    const partial = { id: "t", name: "x", fields: [{ name: "a", type: "INT" }] };
    const [fixed] = ensureTypeIds([partial], seqIds("gen"));
    expect(fixed?.id).toBe("t");
    expect(fixed?.fields[0]?.id).toBe("gen1");
  });
});

describe("applyOps / validation", () => {
  it("folds a sequence of ops", () => {
    const state = applyOps(
      createEmptyState(),
      [
        { type: "setDatabase", database: "postgresql" },
        { type: "addTable", data: null },
        { type: "addEnum", data: null },
      ],
      { generateId: seqIds() },
    );
    expect(state.database).toBe("postgresql");
    expect(state.tables).toHaveLength(1);
    expect(state.enums).toHaveLength(1);
  });

  it("rejects malformed op payloads with a VALIDATION error", () => {
    // `id` must be a string.
    expect(() => parseOp({ type: "updateTable", id: 7, updates: {} })).toThrow(DiagramCoreError);
    try {
      parseOp({ type: "updateTable", id: 7, updates: {} });
    } catch (error) {
      expect((error as DiagramCoreError).code).toBe("VALIDATION");
      expect((error as DiagramCoreError).message).toContain('Invalid op "updateTable"');
    }
  });

  it("rejects unknown op types", () => {
    expect(() => parseOp({ type: "explodeDatabase" })).toThrow(DiagramCoreError);
  });

  it("keeps unknown entity keys (loose schemas) instead of stripping them", () => {
    const { state: next } = applyOp(createEmptyState(), {
      type: "addRelationship",
      data: { ...relationship("r1"), customKey: "kept" },
    });
    expect(next.relationships[0]?.["customKey"]).toBe("kept");
  });

  it("DEEP-clones the importDiagram payload (zod alone does not)", () => {
    // zod rebuilds only what the schema describes; diagramImportSchema's
    // entities are `z.looseObject({})`, so without an explicit clone the
    // nested arrays/objects would still be the caller's. applyImportDiagram
    // structuredClones the payload.
    const payload = table("t1");
    const { state: next } = applyOp(createEmptyState(), {
      type: "importDiagram",
      diagram: { tables: [payload] },
    });

    expect(next.tables[0]).toEqual(payload);
    expect(next.tables[0]).not.toBe(payload);
    expect(next.tables[0]?.fields).not.toBe(payload.fields);
    expect(next.tables[0]?.fields[0]).not.toBe(payload.fields[0]);

    // ...and mutating the caller's copy afterwards cannot reach the state.
    payload.fields[0]!.name = "mutated_after_import";
    expect(next.tables[0]?.fields[0]?.name).not.toBe("mutated_after_import");
  });
});
