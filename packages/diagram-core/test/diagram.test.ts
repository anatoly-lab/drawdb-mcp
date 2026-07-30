import { describe, expect, it } from "vitest";

import {
  applyOp,
  applyOps,
  createEmptyState,
  DATABASE_IDS,
  DB,
  DiagramCoreError,
  diagramStateSchema,
  ensureEnumIds,
  ensureTypeIds,
  parseOp,
  selectDiagram,
} from "../src/index.js";
import type { DrawDBEnum, DrawDBType } from "../src/index.js";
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
  const enumOf = (id: string): DrawDBEnum => ({ id, name: id, values: [] });
  const typeOf = (id: string): DrawDBType => ({ id, name: id, fields: [] });

  it("replaces the database without touching anything else", () => {
    const state = stateWith({ tables: [table("t1")] });
    const { state: next } = applyOp(state, { type: "setDatabase", database: "postgresql" });
    expect(next.database).toBe("postgresql");
    expect(next.tables).toEqual(state.tables);
  });

  it("REJECTS an unknown dialect (it used to be a raw setter: `duckdb` passed through)", () => {
    // `database` indexes dbToTypes and the capability table; an id neither knows
    // silently degrades every dialect-driven feature at once.
    expect(() => parseOp({ type: "setDatabase", database: "duckdb" })).toThrow(DiagramCoreError);
    try {
      parseOp({ type: "setDatabase", database: "duckdb" });
    } catch (error) {
      expect((error as DiagramCoreError).code).toBe("VALIDATION");
    }
  });

  it("accepts every legal DB id", () => {
    for (const database of DATABASE_IDS) {
      expect(applyOp(createEmptyState(), { type: "setDatabase", database }).state.database).toBe(
        database,
      );
    }
  });

  it("REFUSES a switch to a dialect that cannot hold the diagram's enums", () => {
    // Refuses rather than strips: the `setDatabase` push carries only
    // `{ database }`, so a stripping backend would leave the attached GUI
    // holding enums the source of truth had deleted.
    const state = stateWith({ database: DB.POSTGRES, enums: [enumOf("e1"), enumOf("e2")] });
    expect(() => applyOp(state, { type: "setDatabase", database: DB.MYSQL })).toThrow(
      'Cannot switch to database "mysql": it does not support enums, and the diagram has 2. Delete them first.',
    );
    try {
      applyOp(state, { type: "setDatabase", database: DB.MYSQL });
    } catch (error) {
      expect((error as DiagramCoreError).code).toBe("UNSUPPORTED");
      expect((error as DiagramCoreError).details).toEqual({ database: "mysql", enums: 2 });
    }
  });

  it("REFUSES a switch to a dialect that cannot hold the diagram's custom types", () => {
    const state = stateWith({ database: DB.POSTGRES, types: [typeOf("ty1")] });
    expect(() => applyOp(state, { type: "setDatabase", database: DB.SQLITE })).toThrow(
      'Cannot switch to database "sqlite": it does not support custom types, and the diagram has 1. Delete them first.',
    );
  });

  it("allows the switch once the unsupported collections are empty", () => {
    const cleaned = stateWith({ database: DB.POSTGRES, tables: [table("t1")] });
    expect(applyOp(cleaned, { type: "setDatabase", database: DB.MYSQL }).state.database).toBe(
      "mysql",
    );
  });

  it("allows postgresql -> generic while TYPES are present (generic hasTypes)", () => {
    const state = stateWith({ database: DB.POSTGRES, types: [typeOf("ty1")] });
    const { state: next } = applyOp(state, { type: "setDatabase", database: DB.GENERIC });
    expect(next.database).toBe("generic");
    expect(next.types).toEqual(state.types);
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
          // postgresql, because the back-fill only happens for a dialect that
          // HAS enums/types — see "capability resolution" below.
          database: "postgresql",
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
      createEmptyState(DB.POSTGRES),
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

// ============================================================================
// importDiagram: LEGACY ID NORMALISATION
//
// The payload schema is deliberately loose, but the STATE schema is not — every
// id on it is `z.string()` and the backend validates each commit against it. The
// diagrams real callers feed this op (seeded templates, old IndexedDB rows, JSON
// exported before the nanoid change) still carry `id: 0, 1, 2…`, and legacy FIELD
// ids restart at 0 in every table, which is the whole reason the field map is
// keyed on the (table, field) pair.
// ============================================================================

/** A pre-nanoid diagram: numeric ids everywhere, field ids restarting per table. */
function legacyDiagram() {
  const legacyField = (id: number, name: string) => ({
    id,
    name,
    type: "INT",
    primary: false,
    unique: false,
    notNull: false,
    increment: false,
    default: "",
    check: "",
    comment: "",
  });
  const legacyTable = (id: number, name: string, fields: object[]) => ({
    id,
    name,
    x: 0,
    y: 0,
    fields,
    comment: "",
    indices: [],
    color: "#175e7a",
  });

  return {
    database: DB.POSTGRES,
    tables: [
      legacyTable(0, "users", [legacyField(0, "id"), legacyField(1, "email")]),
      legacyTable(1, "posts", [legacyField(0, "id"), legacyField(1, "user_id")]),
    ],
    relationships: [
      {
        // posts.user_id -> users.id
        id: 0,
        name: "posts_user_id_fk",
        startTableId: 1,
        startFieldId: 1,
        endTableId: 0,
        endFieldId: 0,
        cardinality: "many_to_one",
        updateConstraint: "No action",
        deleteConstraint: "No action",
      },
      {
        // posts.id -> users.id: BOTH endpoints are field `0`, in DIFFERENT
        // tables. A flat field map would collapse them onto one field.
        id: 1,
        name: "posts_id_fk",
        startTableId: 1,
        startFieldId: 0,
        endTableId: 0,
        endFieldId: 0,
        cardinality: "one_to_one",
        updateConstraint: "No action",
        deleteConstraint: "No action",
      },
    ],
  };
}

describe("importDiagram: legacy numeric ids", () => {
  it("re-mints every table/field/relationship id as a STRING", () => {
    const { state: next } = applyOp(
      createEmptyState(),
      { type: "importDiagram", diagram: legacyDiagram() },
      testDeps(),
    );

    expect(next.tables.map((t) => t.id)).toEqual(["id1", "id4"]);
    expect(next.tables[0]?.fields.map((f) => f.id)).toEqual(["id2", "id3"]);
    expect(next.tables[1]?.fields.map((f) => f.id)).toEqual(["id5", "id6"]);
    expect(next.relationships.map((r) => r.id)).toEqual(["id7", "id8"]);

    // Nothing else about the entities is touched.
    expect(next.tables.map((t) => t.name)).toEqual(["users", "posts"]);
    expect(next.relationships[0]?.name).toBe("posts_user_id_fk");
  });

  it("re-points relationship endpoints at the NEW table/field ids", () => {
    const { state: next } = applyOp(
      createEmptyState(),
      { type: "importDiagram", diagram: legacyDiagram() },
      testDeps(),
    );

    const users = next.tables[0]!;
    const posts = next.tables[1]!;
    const [userIdFk, idFk] = next.relationships;

    expect(userIdFk).toMatchObject({
      startTableId: posts.id,
      startFieldId: posts.fields[1]!.id,
      endTableId: users.id,
      endFieldId: users.fields[0]!.id,
    });

    // THE PER-TABLE RESTART: both endpoints were field `0`, and they must land
    // on two DIFFERENT fields.
    expect(idFk).toMatchObject({
      startTableId: posts.id,
      startFieldId: posts.fields[0]!.id,
      endTableId: users.id,
      endFieldId: users.fields[0]!.id,
    });
    expect(idFk?.startFieldId).not.toBe(idFk?.endFieldId);
  });

  it("produces a state the STRICT diagramStateSchema accepts", () => {
    // The point of the whole exercise: this payload used to be committed as-is
    // and then rejected by the store's invariant.
    const { state: next } = applyOp(
      createEmptyState(),
      { type: "importDiagram", diagram: legacyDiagram() },
      testDeps(),
    );
    expect(() => diagramStateSchema.parse(next)).not.toThrow();
    expect(diagramStateSchema.safeParse({ ...next, tables: legacyDiagram().tables }).success).toBe(
      false,
    );
  });

  it("keeps ids that are ALREADY strings, and resolves a MIXED payload consistently", () => {
    const kept = table("keep", { fields: [{ ...table("x").fields[0]!, id: "keep_f1" }] });
    const legacy = legacyDiagram();

    const { state: next } = applyOp(
      createEmptyState(),
      {
        type: "importDiagram",
        diagram: {
          database: "postgresql",
          tables: [kept, legacy.tables[0]!],
          relationships: [
            // string endpoints: nothing to re-point, passed through verbatim
            {
              ...relationship("r_keep"),
              startTableId: "keep",
              startFieldId: "keep_f1",
              endTableId: "keep",
              endFieldId: "keep_f1",
            },
            // numeric endpoints into the legacy table: re-pointed
            {
              id: 7,
              name: "legacy_fk",
              startTableId: 0,
              startFieldId: 1,
              endTableId: 0,
              endFieldId: 0,
              cardinality: "many_to_one",
              updateConstraint: "No action",
              deleteConstraint: "No action",
            },
          ],
        },
      },
      testDeps(),
    );

    expect(next.tables[0]?.id).toBe("keep");
    expect(next.tables[0]?.fields[0]?.id).toBe("keep_f1");
    expect(next.tables[1]?.id).toBe("id1");

    const [kptRel, legacyRel] = next.relationships;
    expect(kptRel).toMatchObject({
      id: "r_keep",
      startTableId: "keep",
      startFieldId: "keep_f1",
      endTableId: "keep",
      endFieldId: "keep_f1",
    });
    expect(legacyRel).toMatchObject({
      startTableId: next.tables[1]!.id,
      startFieldId: next.tables[1]!.fields[1]!.id,
      endFieldId: next.tables[1]!.fields[0]!.id,
    });
    expect(legacyRel?.id).not.toBe(7);
    expect(typeof legacyRel?.id).toBe("string");
  });

  it("DROPS a relationship whose numeric endpoints resolve to nothing", () => {
    // reIdTemplate's precedent (apps/gui/src/data/newDiagram.js): a dangling
    // edge is already broken, and shipping an unresolvable id would only fail
    // the commit for the whole import.
    const legacy = legacyDiagram();
    const { state: next } = applyOp(
      createEmptyState(),
      {
        type: "importDiagram",
        diagram: {
          database: "postgresql",
          tables: legacy.tables,
          relationships: [
            legacy.relationships[0]!,
            { ...legacy.relationships[1]!, id: 2, startTableId: 99 },
            { ...legacy.relationships[1]!, id: 3, startFieldId: 99 },
          ],
        },
      },
      testDeps(),
    );

    expect(next.relationships).toHaveLength(1);
    expect(next.relationships[0]?.name).toBe("posts_user_id_fk");
  });

  it('keys the maps on the RAW value: `0` and `"0"` are two different tables', () => {
    // The reason the old->new maps are `Map<unknown, string>` and not keyed on a
    // stringified id. A payload where one table is `"id": 0` and another is
    // `"id": "0"` is pathological but representable, and collapsing the two
    // would re-point a relationship at the WRONG table — silently.
    const numericTable = {
      ...table("ignored"),
      id: 0,
      name: "numeric",
      fields: [{ ...table("x").fields[0]!, id: 0, name: "n_id" }],
    };
    const stringTable = {
      ...table("ignored"),
      id: "0",
      name: "stringy",
      fields: [{ ...table("x").fields[0]!, id: "0", name: "s_id" }],
    };

    const { state: next } = applyOp(
      createEmptyState(),
      {
        type: "importDiagram",
        diagram: {
          tables: [numericTable, stringTable],
          relationships: [
            {
              id: 0,
              name: "numeric_to_stringy",
              startTableId: 0,
              startFieldId: 0,
              endTableId: "0",
              endFieldId: "0",
              cardinality: "many_to_one",
              updateConstraint: "No action",
              deleteConstraint: "No action",
            },
          ],
        },
      },
      testDeps(),
    );

    const [numeric, stringy] = next.tables;
    expect(numeric?.name).toBe("numeric");
    expect(stringy?.id).toBe("0"); // kept verbatim
    expect(numeric?.id).not.toBe(stringy?.id);

    const [rel] = next.relationships;
    expect(rel).toMatchObject({
      startTableId: numeric!.id,
      startFieldId: numeric!.fields[0]!.id,
      endTableId: "0",
      endFieldId: "0",
    });
    expect(rel?.startTableId).not.toBe(rel?.endTableId);
    expect(rel?.startFieldId).not.toBe(rel?.endFieldId);
  });

  it("CLEAR mode drops a relationship whose STRING endpoint nothing in the payload defines", () => {
    // The mixed-quoting hole: the payload's table is `"id": 0` while the
    // relationship says `"startTableId": "0"`. A string pass-through would
    // commit a dangling edge nothing downstream ever flags — in clear mode the
    // payload IS the whole universe, so a map hit is required.
    const legacy = legacyDiagram();
    const { state: next, result } = applyOp(
      createEmptyState(),
      {
        type: "importDiagram",
        diagram: {
          database: DB.POSTGRES,
          tables: legacy.tables,
          relationships: [
            { ...legacy.relationships[0]!, id: 0, startTableId: "1" },
            { ...legacy.relationships[0]!, id: 1, startFieldId: "1" },
            { ...legacy.relationships[0]!, id: 2, endTableId: "ghost" },
            legacy.relationships[1]!,
          ],
        },
      },
      testDeps(),
    );

    expect(next.relationships).toHaveLength(1);
    expect(next.relationships[0]?.name).toBe("posts_id_fk");
    expect(result.droppedRelationships).toHaveLength(3);
  });

  it("REPORTS the dropped relationships, exactly as they arrived", () => {
    // The op result is what lets the tool layer warn instead of losing foreign
    // keys silently (import_dbml already warns about dropped enums this way).
    const legacy = legacyDiagram();
    const dangling = { ...legacy.relationships[0]!, id: 42, name: "dangler", startTableId: 99 };

    const { result } = applyOp(
      createEmptyState(),
      {
        type: "importDiagram",
        diagram: { database: DB.POSTGRES, tables: legacy.tables, relationships: [dangling] },
      },
      testDeps(),
    );

    expect(result.droppedRelationships).toEqual([dangling]);
    // ...and it is the PAYLOAD's shape, not a half-normalised hybrid.
    expect(result.droppedRelationships[0]).toMatchObject({ id: 42, startTableId: 99 });
  });

  it("REPORTS an empty list when nothing was dropped", () => {
    const { result } = applyOp(
      createEmptyState(),
      { type: "importDiagram", diagram: legacyDiagram() },
      testDeps(),
    );
    expect(result.droppedRelationships).toEqual([]);
  });

  it("leaves a malformed table alone instead of throwing (the state schema reports it)", () => {
    // `fields` that is not an array must not crash the reducer.
    const { state: next } = applyOp(
      createEmptyState(),
      { type: "importDiagram", diagram: { tables: [{ id: 0, name: "broken", fields: null }] } },
      testDeps(),
    );
    expect(next.tables[0]).toMatchObject({ id: "id1", fields: null });
    expect(diagramStateSchema.safeParse(next).success).toBe(false);
  });

  it("MERGE mode normalises the incoming payload only, never the existing state", () => {
    const current = stateWith({
      tables: [table("existing")],
      relationships: [
        {
          ...relationship("r_existing"),
          startTableId: "existing",
          startFieldId: "existing_f1",
          endTableId: "existing",
          endFieldId: "existing_f1",
        },
      ],
    });

    const { state: next } = applyOp(
      current,
      {
        type: "importDiagram",
        clearCurrent: false,
        diagram: { notes: [{ id: 0, title: "n", content: "", x: 0, y: 0 }] },
      },
      testDeps(),
    );

    // Untouched collections keep their exact entities (and their identity).
    expect(next.tables).toBe(current.tables);
    expect(next.relationships).toBe(current.relationships);
  });

  it("MERGE mode passes STRING endpoints through so they can resolve against the current state", () => {
    const current = stateWith({ tables: [table("existing")] });
    const { state: next } = applyOp(
      current,
      {
        type: "importDiagram",
        clearCurrent: false,
        diagram: {
          relationships: [
            {
              id: 0,
              name: "into_existing",
              startTableId: "existing",
              startFieldId: "existing_f1",
              endTableId: "existing",
              endFieldId: "existing_f1",
              cardinality: "one_to_one",
              updateConstraint: "No action",
              deleteConstraint: "No action",
            },
          ],
        },
      },
      testDeps(),
    );

    // Its own numeric id is re-minted; the endpoints are NOT dropped.
    expect(next.relationships[0]).toMatchObject({
      id: "id1",
      startTableId: "existing",
      endFieldId: "existing_f1",
    });
  });
});

// ============================================================================
// importDiagram: DIALECT CAPABILITY RESOLUTION
//
// `resolveEnumsTypes` (apps/gui/src/utils/enumsTypes.js) verbatim: supported ->
// the source's (ids back-filled), not supported -> EMPTY. Import RESOLVES where
// `addEnum`/`addType` REFUSE, because a whole document arriving from somewhere
// that never had a dialect to agree with is still worth keeping.
// ============================================================================

describe("importDiagram: enums/types vs the target dialect", () => {
  const payload = {
    enums: [{ id: "e1", name: "status", values: ["a"] }],
    types: [{ id: "ty1", name: "addr", fields: [{ id: "f", name: "street", type: "VARCHAR" }] }],
  };

  it("STRIPS both onto mysql", () => {
    const { state: next } = applyOp(
      createEmptyState(DB.POSTGRES),
      { type: "importDiagram", diagram: { database: "mysql", ...payload } },
      testDeps(),
    );
    expect(next.database).toBe("mysql");
    expect(next.enums).toEqual([]);
    expect(next.types).toEqual([]);
  });

  it("strips ENUMS but keeps TYPES onto generic (upstream's asymmetry)", () => {
    const { state: next } = applyOp(
      createEmptyState(DB.POSTGRES),
      { type: "importDiagram", diagram: { database: "generic", ...payload } },
      testDeps(),
    );
    expect(next.enums).toEqual([]);
    expect(next.types).toHaveLength(1);
  });

  it("keeps both onto postgresql", () => {
    const { state: next } = applyOp(
      createEmptyState(),
      { type: "importDiagram", diagram: { database: "postgresql", ...payload } },
      testDeps(),
    );
    expect(next.enums).toHaveLength(1);
    expect(next.types).toHaveLength(1);
  });

  it("MERGE mode drops the EXISTING enums when the payload switches to a dialect without them", () => {
    // The result has to satisfy the resulting dialect even when the payload says
    // nothing about enums at all.
    const current = stateWith({
      database: DB.POSTGRES,
      enums: [{ id: "e1", name: "status", values: [] }],
      types: [{ id: "ty1", name: "addr", fields: [] }],
    });

    const { state: next } = applyOp(
      current,
      { type: "importDiagram", clearCurrent: false, diagram: { database: "mysql" } },
      testDeps(),
    );

    expect(next.enums).toEqual([]);
    expect(next.types).toEqual([]);
  });

  it("MERGE mode keeps them BY REFERENCE when the dialect does not change", () => {
    // Identity matters: the GUI's importDiagram handler skips the setter for
    // every collection that came back unchanged.
    const current = stateWith({
      database: DB.POSTGRES,
      enums: [{ id: "e1", name: "status", values: [] }],
      types: [{ id: "ty1", name: "addr", fields: [] }],
    });
    const { state: next } = applyOp(
      current,
      { type: "importDiagram", clearCurrent: false, diagram: { tables: [] } },
      testDeps(),
    );
    expect(next.enums).toBe(current.enums);
    expect(next.types).toBe(current.types);
  });
});

// ============================================================================
// The `database` VALUE is closed (schemas.ts `databaseSchema`).
// ============================================================================

describe("database validation", () => {
  it("rejects a bogus dialect on importDiagram, at PARSE time", () => {
    expect(() =>
      parseOp({ type: "importDiagram", diagram: { database: "not-a-db", tables: [] } }),
    ).toThrow(DiagramCoreError);
    try {
      parseOp({ type: "importDiagram", diagram: { database: "not-a-db", tables: [] } });
    } catch (error) {
      expect((error as DiagramCoreError).code).toBe("VALIDATION");
      expect((error as DiagramCoreError).message).toContain("diagram.database");
    }
  });

  it("rejects it in the STATE schema too — the handshake and every commit", () => {
    expect(
      diagramStateSchema.safeParse({ ...createEmptyState(), database: "not-a-db" }).success,
    ).toBe(false);
    // The legacy pre-rename Transact-SQL id is knowingly NOT accepted.
    expect(diagramStateSchema.safeParse({ ...createEmptyState(), database: "mssql" }).success).toBe(
      false,
    );
  });

  it("accepts EVERY legal DB id, in both schemas", () => {
    expect(DATABASE_IDS).toEqual([
      "mysql",
      "postgresql",
      "transactsql",
      "sqlite",
      "mariadb",
      "oraclesql",
      "generic",
    ]);

    for (const database of DATABASE_IDS) {
      expect(diagramStateSchema.safeParse({ ...createEmptyState(), database }).success).toBe(true);
      expect(parseOp({ type: "importDiagram", diagram: { database, tables: [] } })).toMatchObject({
        diagram: { database },
      });
    }
  });

  it("still allows an import payload with NO database (it falls back to generic)", () => {
    const { state: next } = applyOp(
      createEmptyState(DB.POSTGRES),
      { type: "importDiagram", diagram: { tables: [] } },
      testDeps(),
    );
    expect(next.database).toBe(DB.GENERIC);
  });
});
