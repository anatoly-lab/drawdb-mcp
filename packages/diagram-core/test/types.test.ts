import { describe, expect, it } from "vitest";

import {
  applyAddType,
  applyOp,
  applyUpdateType,
  createEmptyState,
  resolveDeps,
} from "../src/index.js";
import type { DrawDBType, OpOf } from "../src/index.js";
import { expectNoMutation, stateWith, testDeps } from "./helpers.js";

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
    // z.string()), so the domain keeps one meaning of "id".
    const state = stateWith({ types: [typeEntity("abc")] });
    const { state: next } = applyOp(state, {
      type: "updateType",
      id: "0",
      updates: { name: "byIndex" },
    });
    expect(next.types).toEqual(state.types);
  });

  it("is a SILENT no-op for an unknown id (useTypeHandlers.js does not pre-validate)", () => {
    const state = stateWith({ types: [typeEntity("abc")] });
    expect(
      applyOp(state, { type: "updateType", id: "ghost", updates: { name: "x" } }).state.types,
    ).toEqual(state.types);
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
