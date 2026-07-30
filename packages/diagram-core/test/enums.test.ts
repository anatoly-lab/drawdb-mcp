import { describe, expect, it } from "vitest";

import {
  applyAddEnum,
  applyOp,
  createEmptyState,
  DB,
  DiagramCoreError,
  resolveDeps,
} from "../src/index.js";
import type { DrawDBEnum } from "../src/index.js";
import { expectNoMutation, stateWith, testDeps } from "./helpers.js";

const enumEntity = (id: string, overrides: Partial<DrawDBEnum> = {}): DrawDBEnum => ({
  id,
  name: id,
  values: [],
  ...overrides,
});

/**
 * Enums only exist on a dialect that HAS them, so every state below is
 * PostgreSQL — the empty default (`generic`) refuses `addEnum` outright, which
 * is what the "dialect gate" suite at the bottom of this file pins.
 */
const enumsState = (enums: DrawDBEnum[] = []) => stateWith({ database: DB.POSTGRES, enums });

describe("addEnum", () => {
  it("creates an empty enum named after the CURRENT COUNT, with a generated id", () => {
    const state = enumsState([enumEntity("e0")]);
    const { state: next, result } = applyOp(state, { type: "addEnum", data: null }, testDeps());

    // EnumsContextProvider: `name: \`enum_${enums.length}\`` — the index, not the id.
    expect(result).toEqual({ id: "id1", name: "enum_1", values: [] });
    expect(next.enums).toHaveLength(2);
  });

  it("appends non-null data VERBATIM, minting nothing and imposing no index rule", () => {
    const materialized = enumEntity("given", { name: "status", values: ["a", "b"] });
    const deps = testDeps();
    const { state: next, result } = applyOp(
      enumsState([enumEntity("e0")]),
      { type: "addEnum", data: materialized },
      deps,
    );

    expect(result).toEqual(materialized);
    expect(next.enums.at(-1)).toBe(result);
    expect(next.enums.map((e) => e.id)).toEqual(["e0", "given"]);
    // The id factory was untouched: the next default add still starts at id1.
    expect(applyOp(next, { type: "addEnum", data: null }, deps).result.id).toBe("id1");
  });

  it("stores the caller's own object when called directly (no zod rebuild)", () => {
    const materialized = enumEntity("given");
    const { result } = applyAddEnum(
      createEmptyState(DB.POSTGRES),
      { type: "addEnum", data: materialized },
      resolveDeps(testDeps()),
    );
    expect(result).toBe(materialized);
  });

  it("REJECTS a materialized add whose id is already taken", () => {
    const state = enumsState([enumEntity("e1")]);
    expect(() => applyOp(state, { type: "addEnum", data: enumEntity("e1") }, testDeps())).toThrow(
      'Enum with id "e1" already exists',
    );
  });

  it("accepts a materialized add with a fresh id", () => {
    const state = enumsState([enumEntity("e1")]);
    const { state: next } = applyOp(state, { type: "addEnum", data: enumEntity("e2") }, testDeps());
    expect(next.enums.map((e) => e.id)).toEqual(["e1", "e2"]);
  });
});

describe("updateEnum", () => {
  it("merges updates, matching by STRING id (never parseInt)", () => {
    const state = stateWith({ enums: [enumEntity("abc"), enumEntity("def")] });
    const { state: next } = applyOp(state, {
      type: "updateEnum",
      id: "def",
      updates: { name: "status", values: ["a", "b"] },
    });
    expect(next.enums[1]).toEqual({ id: "def", name: "status", values: ["a", "b"] });
  });

  it("is a SILENT no-op for an unknown id (useEnumHandlers.js does not pre-validate)", () => {
    const state = stateWith({ enums: [enumEntity("abc")] });
    const { state: next } = applyOp(state, {
      type: "updateEnum",
      id: "ghost",
      updates: { name: "x" },
    });
    expect(next.enums).toEqual(state.enums);
  });
});

describe("deleteEnum", () => {
  it("removes by id without re-indexing anything", () => {
    const state = stateWith({ enums: [enumEntity("a"), enumEntity("b"), enumEntity("c")] });
    const { state: next } = applyOp(state, { type: "deleteEnum", id: "b" });
    expect(next.enums.map((e) => e.id)).toEqual(["a", "c"]);
  });

  it("throws NOT_FOUND for an unknown id", () => {
    expect(() =>
      applyOp(stateWith({ enums: [enumEntity("a")] }), { type: "deleteEnum", id: "ghost" }),
    ).toThrow('Enum with id "ghost" not found');
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ enums: [enumEntity("a"), enumEntity("b")] });
    expectNoMutation(state, () => applyOp(state, { type: "deleteEnum", id: "a" }));
  });
});

describe("addEnum: dialect capability gate", () => {
  // `hasEnums` per apps/gui/src/data/databases.js: PostgreSQL only. The gate
  // exists because the GUI hides the Enums tab (and drops the key on save) for
  // every other dialect, so an enum added there is invisible and unremovable.
  it("throws UNSUPPORTED on mysql", () => {
    const state = stateWith({ database: DB.MYSQL });
    expect(() => applyOp(state, { type: "addEnum", data: null }, testDeps())).toThrow(
      'Enums are not supported by database "mysql"',
    );
    try {
      applyOp(state, { type: "addEnum", data: null }, testDeps());
    } catch (error) {
      expect((error as DiagramCoreError).code).toBe("UNSUPPORTED");
    }
  });

  it("throws UNSUPPORTED on generic — which HAS types but NOT enums (upstream's table)", () => {
    expect(() => applyOp(createEmptyState(), { type: "addEnum", data: null }, testDeps())).toThrow(
      'Enums are not supported by database "generic"',
    );
  });

  it("throws for a MATERIALIZED add too, before the duplicate-id guard", () => {
    // Order matters: an unsupported dialect is the more fundamental refusal, so
    // it must not depend on whether the id happens to collide.
    const state = stateWith({ database: DB.SQLITE, enums: [enumEntity("e1")] });
    expect(() => applyOp(state, { type: "addEnum", data: enumEntity("e1") }, testDeps())).toThrow(
      'Enums are not supported by database "sqlite"',
    );
  });

  it("allows postgresql", () => {
    const { state: next } = applyOp(
      createEmptyState(DB.POSTGRES),
      { type: "addEnum", data: null },
      testDeps(),
    );
    expect(next.enums).toHaveLength(1);
  });

  it("has NO OPINION when the caller's slice carries no database (the GUI's EnumsContext)", () => {
    // EnumsContextProvider calls `applyAddEnum({ enums }, ...)` — its dialect
    // lives in a different React context. Gating that would break the editor's
    // own Add-enum button.
    const { state: next, result } = applyAddEnum(
      { enums: [] },
      { type: "addEnum", data: null },
      resolveDeps(testDeps()),
    );
    expect(result.id).toBe("id1");
    expect(next.enums).toHaveLength(1);
  });

  it("does NOT gate update/delete — cleanup of an adopted ghost must stay possible", () => {
    // `openSession`/`replaceState` can seed enums onto a dialect that refuses
    // them (the state schema cannot express a cross-field rule), so the edit
    // paths are the only way out.
    const ghosted = stateWith({ database: DB.MYSQL, enums: [enumEntity("ghost")] });

    const renamed = applyOp(ghosted, {
      type: "updateEnum",
      id: "ghost",
      updates: { name: "renamed" },
    }).state;
    expect(renamed.enums[0]?.name).toBe("renamed");

    expect(applyOp(ghosted, { type: "deleteEnum", id: "ghost" }).state.enums).toEqual([]);
  });
});
