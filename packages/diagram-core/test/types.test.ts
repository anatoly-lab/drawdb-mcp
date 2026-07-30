import { describe, expect, it } from "vitest";

import {
  applyAddType,
  applyOp,
  applyUpdateType,
  createEmptyState,
  DB,
  DiagramCoreError,
  hasEntityWithId,
  resolveDeps,
} from "../src/index.js";
import type { DrawDBType, OpOf } from "../src/index.js";
import { expectNoMutation, seqIds, stateWith, testDeps } from "./helpers.js";

const typeEntity = (id: string, overrides: Partial<DrawDBType> = {}): DrawDBType => ({
  id,
  name: id,
  fields: [],
  ...overrides,
});

describe("addType", () => {
  it("creates an empty type named after the CURRENT COUNT, with an empty comment", () => {
    const state = stateWith({ types: [typeEntity("t0")] });
    const { state: next, result } = applyOp(state, { type: "addType", data: null }, testDeps());
    expect(result).toEqual({ id: "id1", name: "type_1", fields: [], comment: "" });
    expect(next.types).toHaveLength(2);
  });

  it("appends non-null data VERBATIM, minting nothing and imposing no index rule", () => {
    const materialized = typeEntity("given", {
      name: "address",
      fields: [{ name: "street", type: "VARCHAR" }],
    });
    const deps = testDeps();
    const { state: next, result } = applyOp(
      stateWith({ types: [typeEntity("t0")] }),
      { type: "addType", data: materialized },
      deps,
    );

    // Note there is NO `comment: ""` seeding here — that is a DEFAULT-add
    // concern; a materialized append stores exactly what it was given.
    expect(result).toEqual(materialized);
    expect(next.types.at(-1)).toBe(result);
    expect(next.types.map((t) => t.id)).toEqual(["t0", "given"]);
    expect(applyOp(next, { type: "addType", data: null }, deps).result.id).toBe("id1");
  });

  it("stores the caller's own object when called directly (no zod rebuild)", () => {
    const materialized = typeEntity("given");
    const { result } = applyAddType(
      createEmptyState(),
      { type: "addType", data: materialized },
      resolveDeps(testDeps()),
    );
    expect(result).toBe(materialized);
  });

  it("REJECTS a materialized add whose id is already taken", () => {
    const state = stateWith({ types: [typeEntity("t1")] });
    expect(() => applyOp(state, { type: "addType", data: typeEntity("t1") }, testDeps())).toThrow(
      'Type with id "t1" already exists',
    );
  });

  it("accepts a materialized add with a fresh id", () => {
    const state = stateWith({ types: [typeEntity("t1")] });
    const { state: next } = applyOp(state, { type: "addType", data: typeEntity("t2") }, testDeps());
    expect(next.types.map((t) => t.id)).toEqual(["t1", "t2"]);
  });
});

describe("updateType", () => {
  it("back-fills ids on incoming type fields that lack one (useTypeHandlers.js)", () => {
    const state = stateWith({ types: [typeEntity("abc")] });
    const { state: next } = applyOp(
      state,
      {
        type: "updateType",
        id: "abc",
        updates: {
          name: "address",
          fields: [
            { name: "street", type: "VARCHAR" },
            { name: "zip", type: "VARCHAR", id: "kept" },
          ],
        },
      },
      testDeps(),
    );

    expect(next.types[0]).toMatchObject({ id: "abc", name: "address" });
    expect(next.types[0]?.fields.map((f) => f.id)).toEqual(["id1", "kept"]);
  });

  it("leaves updates without a `fields` key untouched", () => {
    const state = stateWith({
      types: [typeEntity("abc", { fields: [{ name: "a", type: "INT" }] })],
    });
    const { state: next } = applyOp(state, {
      type: "updateType",
      id: "abc",
      updates: { name: "renamed" },
    });
    expect(next.types[0]).toEqual({
      id: "abc",
      name: "renamed",
      fields: [{ name: "a", type: "INT" }],
    });
  });

  it("matches by STRING id only — the GUI's numeric/index shim is NOT ported", () => {
    // TypesContextProvider accepts a numeric id as an ARRAY INDEX for
    // TypeField.jsx's benefit. Nothing on the wire can send that (op ids are
    // z.string()), so the domain keeps one meaning of "id" — and "0" is
    // therefore an unknown id here, not "the first type". The index mode never
    // reaches this reducer: the provider's `typeof id === "number"` branch
    // returns before it, shipping a whole-collection SET instead.
    expect(() =>
      applyOp(stateWith({ types: [typeEntity("abc")] }), {
        type: "updateType",
        id: "0",
        updates: { name: "byIndex" },
      }),
    ).toThrow('Type with id "0" not found');
  });

  it("REJECTS an unknown id (the MCP tool must not report success)", () => {
    // Used to be a silent no-op for GUI parity; `update_type` then answered
    // "Type <id> updated successfully" having changed nothing. The GUI keeps its
    // tolerance at its two call sites — see ../src/apply/types.ts. Note this is
    // still not `useTypeHandlers.js` pre-validating, which it does not.
    const state = stateWith({ types: [typeEntity("abc")] });
    const op = { type: "updateType", id: "ghost", updates: { name: "x" } } as const;
    expect(() => applyOp(state, op)).toThrow(DiagramCoreError);
    // Message parity with deleteType.
    expect(() => applyOp(state, op)).toThrow('Type with id "ghost" not found');
    try {
      applyOp(state, op);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DiagramCoreError);
      expect((error as DiagramCoreError).code).toBe("NOT_FOUND");
      expect((error as DiagramCoreError).details).toEqual({ id: "ghost" });
    }
  });

  it("rejects an unknown id WITHOUT consuming the id generator", () => {
    // The guard runs before the type-field back-fill on purpose:
    // TypesContextProvider pins a REPLAYING generator across React's repeat
    // invocations of its updater, and an op that cannot land must not leave that
    // sequence advanced. `fields` here would otherwise have taken "id1".
    const generateId = seqIds();
    expect(() =>
      applyUpdateType(
        stateWith({ types: [typeEntity("abc")] }),
        {
          type: "updateType",
          id: "ghost",
          updates: { fields: [{ name: "street", type: "TEXT" }] },
        },
        resolveDeps({ generateId }),
      ),
    ).toThrow(DiagramCoreError);
    expect(generateId()).toBe("id1");
  });

  it("is EXACTLY hasEntityWithId's accept condition", () => {
    // TypesContextProvider.updateType skips the reducer — in BOTH the `setTypes`
    // updater and the derived SET — when the predicate is false, so the two must
    // agree on every id.
    const state = stateWith({ types: [typeEntity("abc")] });
    for (const id of ["abc", "ghost", "0", ""]) {
      const op = { type: "updateType", id, updates: { name: "renamed" } } as const;
      if (hasEntityWithId(state.types, id)) {
        expect(applyOp(state, op).state.types).not.toEqual(state.types);
      } else {
        expect(() => applyOp(state, op)).toThrow(DiagramCoreError);
      }
    }
  });

  it("no-ops instead of throwing when `updates` is missing entirely", () => {
    // Mirror of the applyUpdateField guard test: the GUI contexts call the
    // apply functions directly (bypassing parseOp), and the old handler read
    // `params.updates?.fields`, so a missing payload must not TypeError.
    const state = stateWith({ types: [typeEntity("abc")] });
    const next = applyUpdateType(
      state,
      { type: "updateType", id: "abc" } as unknown as OpOf<"updateType">,
      resolveDeps(),
    );
    expect(next.types).toEqual(state.types);
  });
});

describe("deleteType", () => {
  it("removes by id", () => {
    const state = stateWith({ types: [typeEntity("a"), typeEntity("b")] });
    const { state: next } = applyOp(state, { type: "deleteType", id: "a" });
    expect(next.types.map((t) => t.id)).toEqual(["b"]);
  });

  it("throws NOT_FOUND for an unknown id", () => {
    expect(() =>
      applyOp(stateWith({ types: [typeEntity("a")] }), { type: "deleteType", id: "ghost" }),
    ).toThrow('Type with id "ghost" not found');
  });

  it("does not mutate the input state", () => {
    const state = stateWith({ types: [typeEntity("a"), typeEntity("b")] });
    expectNoMutation(state, () => applyOp(state, { type: "deleteType", id: "a" }));
  });
});

describe("addType: dialect capability gate", () => {
  // `hasTypes` per apps/gui/src/data/databases.js: postgresql AND generic.
  // The generic case is the one worth pinning — it is why the default empty
  // diagram accepts `addType` while refusing `addEnum`.
  it("allows generic (the empty diagram's dialect) while addEnum on it throws", () => {
    const { state: next } = applyOp(
      createEmptyState(),
      { type: "addType", data: null },
      testDeps(),
    );
    expect(next.types).toHaveLength(1);

    expect(() => applyOp(createEmptyState(), { type: "addEnum", data: null }, testDeps())).toThrow(
      DiagramCoreError,
    );
  });

  it("allows postgresql", () => {
    const { state: next } = applyOp(
      createEmptyState(DB.POSTGRES),
      { type: "addType", data: null },
      testDeps(),
    );
    expect(next.types).toHaveLength(1);
  });

  it("throws UNSUPPORTED on mysql", () => {
    const state = stateWith({ database: DB.MYSQL });
    expect(() => applyOp(state, { type: "addType", data: null }, testDeps())).toThrow(
      'Custom types are not supported by database "mysql"',
    );
    try {
      applyOp(state, { type: "addType", data: null }, testDeps());
    } catch (error) {
      expect((error as DiagramCoreError).code).toBe("UNSUPPORTED");
    }
  });

  it("throws for every other dialect too (sqlite / mariadb / transactsql / oraclesql)", () => {
    for (const database of [DB.SQLITE, DB.MARIADB, DB.MSSQL, DB.ORACLESQL]) {
      expect(() =>
        applyOp(stateWith({ database }), { type: "addType", data: null }, testDeps()),
      ).toThrow(`Custom types are not supported by database "${database}"`);
    }
  });

  it("throws for a MATERIALIZED add too, before the duplicate-id guard", () => {
    // Twin of the enum case: an unsupported dialect is the more fundamental
    // refusal, so it must not depend on whether the id happens to collide.
    const state = stateWith({ database: DB.MYSQL, types: [typeEntity("ty1")] });
    expect(() => applyOp(state, { type: "addType", data: typeEntity("ty1") }, testDeps())).toThrow(
      'Custom types are not supported by database "mysql"',
    );
  });

  it("has NO OPINION when the caller's slice carries no database (the GUI's TypesContext)", () => {
    const { result } = applyAddType(
      { types: [] },
      { type: "addType", data: null },
      resolveDeps(testDeps()),
    );
    expect(result.id).toBe("id1");
  });

  it("does NOT gate update/delete — cleanup of an adopted ghost must stay possible", () => {
    const ghosted = stateWith({ database: DB.MYSQL, types: [typeEntity("ghost")] });

    const renamed = applyOp(ghosted, {
      type: "updateType",
      id: "ghost",
      updates: { name: "renamed" },
    }).state;
    expect(renamed.types[0]?.name).toBe("renamed");

    expect(applyOp(ghosted, { type: "deleteType", id: "ghost" }).state.types).toEqual([]);
  });
});
