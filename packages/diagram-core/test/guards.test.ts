// The `add*` GUARDS, asserted on `code` and `details` rather than only on the
// message.
//
// WHY THIS FILE EXISTS SEPARATELY: the per-entity suites already pin that the
// guards throw and what they say. What they did not pin is the part the WIRE
// depends on. `code` is what `toOrpcError`
// (apps/backend/src/remote-control/server-router.ts) maps to an ORPC status,
// and that status is what the GUI's op queue routes on
// (apps/gui/src/sync/opQueue.js `classify`): VALIDATION -> BAD_REQUEST ->
// "application" -> the client repairs its shadow. Downgrade one of these to a
// bare Error, or reclassify it as NOT_FOUND, and the client silently stops
// repairing — with nothing failing anywhere in between. `details` is the
// machine-readable half of the same contract.
//
// Covered: one materialized-append duplicate-id guard per entity that has one
// (they share `assertUniqueId`, so this is deliberately repetitive rather than
// clever), plus the areas/notes index guard, which carries a DIFFERENT
// `details` shape.

import { describe, expect, it } from "vitest";

import { applyOp, DB, DiagramCoreError } from "../src/index.js";
import type { DrawDBArea, DrawDBEnum, DrawDBNote, DrawDBType, Op } from "../src/index.js";
import { field, relationship, stateWith, table, testDeps } from "./helpers.js";

/** Run `op` and return the DiagramCoreError it must throw. */
function expectCoreError(state: Parameters<typeof applyOp>[0], op: Op): DiagramCoreError {
  try {
    applyOp(state, op, testDeps());
  } catch (error) {
    expect(error).toBeInstanceOf(DiagramCoreError);
    return error as DiagramCoreError;
  }
  throw new Error(`expected ${op.type} to throw`);
}

const enumOf = (id: string): DrawDBEnum => ({ id, name: id, values: [] });
const typeOf = (id: string): DrawDBType => ({ id, name: id, fields: [] });
const areaOf = (id: number): DrawDBArea => ({
  id,
  name: `area_${id}`,
  x: 0,
  y: 0,
  width: 200,
  height: 200,
  color: "#175e7a",
});
const noteOf = (id: number): DrawDBNote => ({ id, title: `note_${id}`, content: "", x: 0, y: 0 });

describe("duplicate-id guard: code + details", () => {
  it("addTable", () => {
    const error = expectCoreError(stateWith({ tables: [table("t1")] }), {
      type: "addTable",
      data: table("t1"),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ id: "t1" });
  });

  it("addField (scoped to the table's own fields)", () => {
    const error = expectCoreError(stateWith({ tables: [table("t1", { fields: [field("f1")] })] }), {
      type: "addField",
      tableId: "t1",
      field: field("f1"),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ id: "f1" });
  });

  it("addRelationship", () => {
    const error = expectCoreError(stateWith({ relationships: [relationship("r1")] }), {
      type: "addRelationship",
      data: relationship("r1"),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ id: "r1" });
  });

  it("addEnum", () => {
    // postgresql: on any other dialect the capability gate below fires FIRST.
    const error = expectCoreError(stateWith({ database: DB.POSTGRES, enums: [enumOf("e1")] }), {
      type: "addEnum",
      data: enumOf("e1"),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ id: "e1" });
  });

  it("addType", () => {
    // No dialect needed, unlike its enum twin above: `stateWith` defaults to
    // `generic`, which HAS types (`hasTypes: true` in upstream's table), so the
    // capability gate passes and the duplicate-id guard is what answers.
    const error = expectCoreError(stateWith({ types: [typeOf("ty1")] }), {
      type: "addType",
      data: typeOf("ty1"),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ id: "ty1" });
  });
});

describe("index-id guard: code + details", () => {
  // Areas and notes are unrepresentable as duplicates (their id IS the index),
  // so they carry the expected/actual pair instead of an id.
  it("addArea", () => {
    const error = expectCoreError(stateWith({ areas: [areaOf(0), areaOf(1)] }), {
      type: "addArea",
      data: areaOf(5),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ expected: 2, actual: 5 });
  });

  it("addNote", () => {
    const error = expectCoreError(stateWith({ notes: [noteOf(0)] }), {
      type: "addNote",
      data: noteOf(4),
    });
    expect(error.code).toBe("VALIDATION");
    expect(error.details).toEqual({ expected: 1, actual: 4 });
  });
});

describe("dialect capability gate: code + details", () => {
  // UNSUPPORTED is the third code, and it is the first one this union actually
  // uses (it was dead until the enum/type gate landed). It maps to BAD_REQUEST
  // alongside VALIDATION, so the GUI's op queue classifies it as an application
  // error and repairs — right answer for "the diagram cannot hold this".
  it("addEnum on a dialect without enums", () => {
    const error = expectCoreError(stateWith({ database: DB.MYSQL }), {
      type: "addEnum",
      data: null,
    });
    expect(error.code).toBe("UNSUPPORTED");
    expect(error.details).toEqual({ database: "mysql" });
  });

  it("addType on a dialect without types", () => {
    const error = expectCoreError(stateWith({ database: DB.SQLITE }), {
      type: "addType",
      data: null,
    });
    expect(error.code).toBe("UNSUPPORTED");
    expect(error.details).toEqual({ database: "sqlite" });
  });

  it("setDatabase away from a dialect whose entities the target refuses", () => {
    const error = expectCoreError(
      stateWith({ database: DB.POSTGRES, types: [typeOf("ty1")], enums: [enumOf("e1")] }),
      { type: "setDatabase", database: DB.MYSQL },
    );
    expect(error.code).toBe("UNSUPPORTED");
    // Enums are reported first: the check order is enums, then types.
    expect(error.details).toEqual({ database: "mysql", enums: 1 });
  });
});

describe("NOT_FOUND stays NOT_FOUND", () => {
  // The other half of the routing contract: these must NOT be VALIDATION, or
  // `toOrpcError` would map them to BAD_REQUEST and blur "you addressed
  // something that isn't there" into "your payload is wrong".
  it("deleteTable on an unknown id", () => {
    const error = expectCoreError(stateWith({}), { type: "deleteTable", id: "nope" });
    expect(error.code).toBe("NOT_FOUND");
    expect(error.details).toEqual({ id: "nope" });
  });

  it("updateNote on an unknown id", () => {
    const error = expectCoreError(stateWith({}), {
      type: "updateNote",
      id: "3",
      updates: { title: "x" },
    });
    expect(error.code).toBe("NOT_FOUND");
    expect(error.details).toEqual({ id: "3" });
  });
});
