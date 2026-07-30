import { describe, expect, it } from "vitest";

import {
  applyOp,
  applyUpdateField,
  createEmptyState,
  DiagramCoreError,
  hasField,
  resolveDeps,
} from "../src/index.js";
import type { OpOf } from "../src/index.js";
import { expectNoMutation, field, relationship, stateWith, table } from "./helpers.js";

/** Stand-in for the GUI's `withTypeDefaults` (useFieldHandlers.js). */
const sizeBackfill = <T extends { type?: string }>(f: T, database: string): T =>
  f.type === "VARCHAR" && (f as Record<string, unknown>)["size"] === undefined
    ? ({ ...f, size: 255, database } as T)
    : f;

const base = () =>
  stateWith({
    tables: [
      table("t1", { fields: [field("f1"), field("f2")] }),
      table("t2", { fields: [field("g1")] }),
    ],
  });

describe("addField", () => {
  it("appends the field to the target table only", () => {
    const state = base();
    const { state: next, result } = applyOp(state, {
      type: "addField",
      tableId: "t1",
      field: field("f3", { name: "email", type: "VARCHAR" }),
    });

    // The wire command returns nothing (fields.contract.ts: output z.void()).
    expect(result).toBeUndefined();
    expect(next.tables[0]?.fields.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
    expect(next.tables[1]).toEqual(state.tables[1]);
  });

  it("REJECTS a field id already taken IN THAT TABLE", () => {
    expect(() => applyOp(base(), { type: "addField", tableId: "t1", field: field("f2") })).toThrow(
      DiagramCoreError,
    );
    expect(() => applyOp(base(), { type: "addField", tableId: "t1", field: field("f2") })).toThrow(
      'Field with id "f2" already exists',
    );
  });

  it("ACCEPTS an id that is only taken in a DIFFERENT table (scope is per-table)", () => {
    // Field ids only have to be unique within their own table.
    const { state: next } = applyOp(base(), {
      type: "addField",
      tableId: "t2",
      field: field("f1"),
    });
    expect(next.tables[1]?.fields.map((f) => f.id)).toEqual(["g1", "f1"]);
  });

  it("checks the duplicate AFTER the missing-table check", () => {
    // A bad tableId is still NOT_FOUND, not a confusing duplicate error.
    expect(() =>
      applyOp(base(), { type: "addField", tableId: "ghost", field: field("f1") }),
    ).toThrow("Table ghost not found");
  });

  it("throws the GUI's unquoted not-found message for an unknown table", () => {
    expect(() =>
      applyOp(base(), { type: "addField", tableId: "ghost", field: field("f3") }),
    ).toThrow("Table ghost not found");
  });

  it("runs the injected type-default hook (GUI back-fills dbToTypes defaultSize)", () => {
    const { state: next } = applyOp(
      base(),
      { type: "addField", tableId: "t1", field: field("f3", { type: "VARCHAR" }) },
      { applyFieldTypeDefaults: sizeBackfill },
    );
    expect(next.tables[0]?.fields[2]).toMatchObject({ id: "f3", size: 255, database: "generic" });
  });

  it("does NOT run the hook on addTable's default id field", () => {
    // DiagramContextProvider builds the default table itself; the GUI's
    // withTypeDefaults only ever sees addField/updateField payloads.
    const seen: unknown[] = [];
    applyOp(
      createEmptyState(),
      { type: "addTable", data: null },
      {
        applyFieldTypeDefaults: <T extends { type?: string }>(f: T) => {
          seen.push(f);
          return f;
        },
      },
    );
    expect(seen).toEqual([]);
  });

  it("does not mutate the input state", () => {
    const state = base();
    expectNoMutation(state, () =>
      applyOp(state, { type: "addField", tableId: "t1", field: field("f3") }),
    );
  });
});

describe("updateField", () => {
  it("merges updates into the matching field", () => {
    const { state: next } = applyOp(base(), {
      type: "updateField",
      tableId: "t1",
      fieldId: "f2",
      updates: { name: "renamed", notNull: true },
    });
    expect(next.tables[0]?.fields[1]).toMatchObject({ id: "f2", name: "renamed", notNull: true });
  });

  it("REJECTS an unknown table id (the MCP tool must not report success)", () => {
    // Used to be a silent no-op for GUI parity; `update_field` then answered
    // "Field <id> updated successfully" having changed nothing. The GUI keeps
    // its tolerance at the call site instead - see the comment in ../src/apply/fields.ts.
    const op = {
      type: "updateField",
      tableId: "ghost",
      fieldId: "f1",
      updates: { name: "x" },
    } as const;
    expect(() => applyOp(base(), op)).toThrow(DiagramCoreError);
    // Message parity with addField: unquoted id.
    expect(() => applyOp(base(), op)).toThrow("Table ghost not found");
    try {
      applyOp(base(), op);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DiagramCoreError);
      expect((error as DiagramCoreError).code).toBe("NOT_FOUND");
      expect((error as DiagramCoreError).details).toEqual({ tableId: "ghost" });
    }
  });

  it("REJECTS a field id that is absent from an EXISTING table", () => {
    const op = {
      type: "updateField",
      tableId: "t1",
      fieldId: "ghost",
      updates: { name: "x" },
    } as const;
    expect(() => applyOp(base(), op)).toThrow("Field ghost not found in table t1");
    try {
      applyOp(base(), op);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DiagramCoreError);
      expect((error as DiagramCoreError).code).toBe("NOT_FOUND");
      // Both ids, like deleteField - the pair is the address.
      expect((error as DiagramCoreError).details).toEqual({ tableId: "t1", fieldId: "ghost" });
    }
  });

  it("scopes the field lookup to the TARGET table (a field id from another one is unknown)", () => {
    // `g1` exists, but on t2 - so t1/g1 is not an address in this diagram.
    expect(() =>
      applyOp(base(), {
        type: "updateField",
        tableId: "t1",
        fieldId: "g1",
        updates: { name: "x" },
      }),
    ).toThrow("Field g1 not found in table t1");
  });

  it("checks the table BEFORE the field, like addField", () => {
    expect(() =>
      applyOp(base(), {
        type: "updateField",
        tableId: "ghost",
        fieldId: "alsoGhost",
        updates: { name: "x" },
      }),
    ).toThrow("Table ghost not found");
  });

  it("keeps unknown keys in `updates` (loose schemas survive .omit().partial())", () => {
    // `size` is not declared on fieldSchema — it must still reach the state,
    // otherwise every MCP-set size would be silently dropped.
    const { state: next } = applyOp(base(), {
      type: "updateField",
      tableId: "t1",
      fieldId: "f1",
      updates: { type: "VARCHAR", size: 120, unsigned: true },
    });
    expect(next.tables[0]?.fields[0]).toMatchObject({ id: "f1", size: 120, unsigned: true });
  });

  it("lets `updates` smuggle in an id and OVERWRITE the field id (GUI parity)", () => {
    // `{ ...field, ...updates }` — the GUI does not strip an `id` key, and
    // fieldUpdatesSchema is loose, so it passes validation. Pinned as-is;
    // normalising it is a behaviour change for a later major.
    const { state: next } = applyOp(base(), {
      type: "updateField",
      tableId: "t1",
      fieldId: "f1",
      updates: { id: "hijacked" },
    });
    expect(next.tables[0]?.fields[0]?.id).toBe("hijacked");
  });

  it("applies type defaults only when the update RETYPES the field", () => {
    const seen: string[] = [];
    const deps = {
      applyFieldTypeDefaults: <T extends { type?: string }>(f: T) => {
        seen.push(String(f.type));
        return f;
      },
    };

    applyOp(
      base(),
      { type: "updateField", tableId: "t1", fieldId: "f1", updates: { name: "only_name" } },
      deps,
    );
    expect(seen).toEqual([]);

    applyOp(
      base(),
      { type: "updateField", tableId: "t1", fieldId: "f1", updates: { type: "VARCHAR" } },
      deps,
    );
    expect(seen).toEqual(["VARCHAR"]);
  });

  it("no-ops instead of throwing when `updates` is missing entirely", () => {
    // `applyOp` would reject this at validation, but the GUI's React contexts
    // call the apply functions DIRECTLY (they own sliced state, not a whole
    // DiagramState). The handler this function replaced guarded
    // `params.updates && typeof params.updates.type === "string"` and left
    // the state untouched, so a missing payload must not TypeError here.
    const state = base();
    const next = applyUpdateField(
      state,
      { type: "updateField", tableId: "t1", fieldId: "f1" } as unknown as OpOf<"updateField">,
      resolveDeps(),
    );
    expect(next.tables).toEqual(state.tables);
  });

  it("does not mutate the input state", () => {
    const state = base();
    expectNoMutation(state, () =>
      applyOp(state, {
        type: "updateField",
        tableId: "t1",
        fieldId: "f1",
        updates: { name: "renamed" },
      }),
    );
  });
});

describe("hasField", () => {
  it("answers for a present pair, an unknown field and an unknown table", () => {
    const state = base();
    expect(hasField(state, "t1", "f1")).toBe(true);
    expect(hasField(state, "t1", "ghost")).toBe(false);
    // No table, no throw — a predicate, unlike `selectTable`.
    expect(hasField(state, "ghost", "f1")).toBe(false);
  });

  it("scopes the field to its own table", () => {
    // `g1` lives on t2, so t1/g1 is not an address (same rule addField relies on).
    expect(hasField(base(), "t1", "g1")).toBe(false);
    expect(hasField(base(), "t2", "g1")).toBe(true);
  });

  it("takes a bare tables slice (what the GUI's setTables updaters hand it)", () => {
    expect(hasField({ tables: base().tables }, "t1", "f2")).toBe(true);
  });

  it("is EXACTLY applyUpdateField's accept condition", () => {
    // The contract the GUI's two `updateField` call sites lean on: they skip the
    // reducer when this is false, so a pair it accepts must never make the
    // reducer throw, and one it rejects must never be silently applied.
    const state = base();
    const pairs: [string, string][] = [
      ["t1", "f1"],
      ["t2", "g1"],
      ["t1", "g1"],
      ["t1", "ghost"],
      ["ghost", "f1"],
      ["ghost", "ghost"],
    ];
    for (const [tableId, fieldId] of pairs) {
      const op = { type: "updateField", tableId, fieldId, updates: { name: "x" } } as const;
      const accepted = hasField(state, tableId, fieldId);
      if (accepted) {
        expect(applyOp(state, op).state.tables).not.toEqual(state.tables);
      } else {
        expect(() => applyOp(state, op)).toThrow(DiagramCoreError);
      }
    }
  });
});

describe("deleteField", () => {
  it("removes the field and cascades ONLY relationships anchored on that table+field", () => {
    const state = stateWith({
      tables: [
        table("t1", { fields: [field("f1"), field("f2")] }),
        table("t2", { fields: [field("g1")] }),
      ],
      relationships: [
        relationship("r_start", { startTableId: "t1", startFieldId: "f1" }),
        relationship("r_end", { endTableId: "t1", endFieldId: "f1" }),
        // Same field id on a DIFFERENT table — must survive.
        relationship("r_other_table", { startTableId: "t2", startFieldId: "f1" }),
        // Same table, different field — must survive.
        relationship("r_other_field", { startTableId: "t1", startFieldId: "f2" }),
      ],
    });

    const { state: next } = applyOp(state, { type: "deleteField", tableId: "t1", fieldId: "f1" });

    expect(next.tables[0]?.fields.map((f) => f.id)).toEqual(["f2"]);
    expect(next.relationships.map((r) => r.id)).toEqual(["r_other_table", "r_other_field"]);
  });

  it("throws the GUI's terse 'Field not found' for both unknown table and unknown field", () => {
    expect(() => applyOp(base(), { type: "deleteField", tableId: "t1", fieldId: "ghost" })).toThrow(
      DiagramCoreError,
    );
    expect(() => applyOp(base(), { type: "deleteField", tableId: "t1", fieldId: "ghost" })).toThrow(
      "Field not found",
    );
    expect(() => applyOp(base(), { type: "deleteField", tableId: "ghost", fieldId: "f1" })).toThrow(
      "Field not found",
    );
  });

  it("does not mutate the input state", () => {
    const state = base();
    expectNoMutation(state, () =>
      applyOp(state, { type: "deleteField", tableId: "t1", fieldId: "f1" }),
    );
  });
});
