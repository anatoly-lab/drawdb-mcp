import { describe, expect, it } from "vitest";
import { ID_BACKFILL, ID_REISSUE, normalizeDiagramIds } from "../src/utils/normalizeIds";

/** Deterministic ids, so the assertions can name them. */
const counter = () => {
  let n = 0;
  return () => `gen${n++}`;
};

const normalize = (document, mode) =>
  normalizeDiagramIds(document, { mode, generateId: counter() });

/** A two-table template in the legacy id model: numeric, fields restarting at 0. */
const legacyDocument = () => ({
  tables: [
    {
      id: 0,
      name: "users",
      fields: [
        { id: 0, name: "id" },
        { id: 1, name: "email" },
      ],
    },
    {
      id: 1,
      name: "posts",
      fields: [
        { id: 0, name: "id" },
        { id: 1, name: "user_id" },
      ],
    },
  ],
  relationships: [
    {
      id: 0,
      name: "fk_posts_user_id_users",
      startTableId: 1,
      startFieldId: 1,
      endTableId: 0,
      endFieldId: 0,
    },
  ],
});

describe("normalizeDiagramIds — minting", () => {
  it("mints a string id for every non-string table, field and relationship id", () => {
    const { tables, relationships } = normalize(legacyDocument());

    const ids = [
      ...tables.map((t) => t.id),
      ...tables.flatMap((t) => t.fields.map((f) => f.id)),
      ...relationships.map((r) => r.id),
    ];
    expect(ids.every((id) => typeof id === "string")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("BACK-FILL keeps every string id verbatim", () => {
    const document = {
      tables: [{ id: "tbl", name: "users", fields: [{ id: "fld", name: "id" }] }],
      relationships: [],
    };

    const { tables } = normalize(document, ID_BACKFILL);

    expect(tables[0].id).toBe("tbl");
    expect(tables[0].fields[0].id).toBe("fld");
  });

  it("BACK-FILL mints only the non-string ids of a MIXED document", () => {
    const document = {
      tables: [{ id: "tbl", name: "users", fields: [{ id: 0, name: "id" }] }],
      relationships: [],
    };

    const { tables } = normalize(document, ID_BACKFILL);

    expect(tables[0].id).toBe("tbl");
    expect(tables[0].fields[0].id).toBe("gen0");
  });

  it("RE-ISSUE replaces string ids too", () => {
    const document = {
      tables: [{ id: "tbl", name: "users", fields: [{ id: "fld", name: "id" }] }],
      relationships: [],
    };

    const { tables } = normalize(document, ID_REISSUE);

    expect(tables[0].id).toBe("gen0");
    expect(tables[0].fields[0].id).toBe("gen1");
  });

  it("back-fills by default", () => {
    const { tables } = normalize({ tables: [{ id: "tbl", fields: [] }] });

    expect(tables[0].id).toBe("tbl");
  });

  it("preserves every non-id property, on both entities and fields", () => {
    const { tables } = normalize({
      tables: [
        {
          id: 0,
          name: "users",
          color: "#175e7a",
          comment: "c",
          indices: [{ id: 0, name: "ix", fields: ["email"] }],
          fields: [{ id: 0, name: "email", type: "VARCHAR", primary: true }],
        },
      ],
    });

    expect(tables[0]).toMatchObject({
      name: "users",
      color: "#175e7a",
      comment: "c",
      // `indices` address their columns by NAME and their own id is table-local,
      // so they are passed through untouched.
      indices: [{ id: 0, name: "ix", fields: ["email"] }],
    });
    expect(tables[0].fields[0]).toMatchObject({ name: "email", type: "VARCHAR", primary: true });
  });

  it("does not mutate the input", () => {
    const document = legacyDocument();

    normalize(document);

    expect(document.tables[0].id).toBe(0);
    expect(document.tables[0].fields[0].id).toBe(0);
    expect(document.relationships[0].startTableId).toBe(1);
  });
});

describe("normalizeDiagramIds — endpoint re-pointing", () => {
  it("re-points a relationship at the new table and field ids", () => {
    const { tables, relationships } = normalize(legacyDocument());

    const [users, posts] = tables;
    expect(relationships[0]).toMatchObject({
      name: "fk_posts_user_id_users",
      startTableId: posts.id,
      startFieldId: posts.fields[1].id,
      endTableId: users.id,
      endFieldId: users.fields[0].id,
    });
  });

  it("keys the field map on the (table, field) PAIR, so id 0 in two tables stays distinct", () => {
    // Both relationships name field `0`; they must resolve to DIFFERENT fields.
    const document = legacyDocument();
    document.relationships = [
      { id: 0, startTableId: 0, startFieldId: 0, endTableId: 1, endFieldId: 0 },
      { id: 1, startTableId: 1, startFieldId: 0, endTableId: 0, endFieldId: 0 },
    ];

    const { tables, relationships } = normalize(document);
    const [users, posts] = tables;

    expect(relationships[0].startFieldId).toBe(users.fields[0].id);
    expect(relationships[0].endFieldId).toBe(posts.fields[0].id);
    expect(relationships[1].startFieldId).toBe(posts.fields[0].id);
    expect(relationships[1].endFieldId).toBe(users.fields[0].id);
    expect(relationships[0].startFieldId).not.toBe(relationships[0].endFieldId);
  });

  it('keeps 0 and "0" as distinct map keys', () => {
    const document = {
      tables: [
        { id: 0, name: "numeric", fields: [{ id: 0, name: "a" }] },
        { id: "0", name: "stringy", fields: [{ id: "0", name: "b" }] },
      ],
      relationships: [
        { id: 0, startTableId: "0", startFieldId: "0", endTableId: 0, endFieldId: 0 },
      ],
    };

    const { tables, relationships } = normalize(document, ID_BACKFILL);
    const [numeric, stringy] = tables;

    // The string-keyed table kept its id; the numeric one was minted. The
    // endpoints must not have crossed over.
    expect(stringy.id).toBe("0");
    expect(numeric.id).toBe("gen0");
    expect(relationships[0].startTableId).toBe("0");
    expect(relationships[0].endTableId).toBe("gen0");
  });
});

describe("normalizeDiagramIds — dropping", () => {
  it("drops a relationship whose table endpoint resolves to nothing", () => {
    const document = legacyDocument();
    document.relationships[0].endTableId = 99;

    const { relationships, droppedRelationships } = normalize(document);

    expect(relationships).toEqual([]);
    expect(droppedRelationships).toHaveLength(1);
  });

  it("drops a relationship whose FIELD endpoint resolves to nothing", () => {
    const document = legacyDocument();
    document.relationships[0].startFieldId = 99;

    const { relationships, droppedRelationships } = normalize(document);

    expect(relationships).toEqual([]);
    expect(droppedRelationships).toHaveLength(1);
  });

  it("drops a STRING endpoint that names nothing in the payload", () => {
    // The mixed-quoting trap: the table says `id: 0`, the relationship says
    // `"0"`. Passing the string through would commit a dangling edge.
    const document = {
      tables: [{ id: 0, name: "users", fields: [{ id: 0, name: "id" }] }],
      relationships: [
        { id: "r", startTableId: "0", startFieldId: "0", endTableId: 0, endFieldId: 0 },
      ],
    };

    const { relationships, droppedRelationships } = normalize(document);

    expect(relationships).toEqual([]);
    expect(droppedRelationships).toHaveLength(1);
  });

  it("reports a dropped relationship exactly AS IT ARRIVED", () => {
    const document = legacyDocument();
    document.relationships[0].endTableId = 99;
    const arrived = { ...document.relationships[0] };

    const { droppedRelationships } = normalize(document);

    expect(droppedRelationships[0]).toEqual(arrived);
  });

  it("keeps the surviving relationships when one is dropped", () => {
    const document = legacyDocument();
    document.relationships.push({
      id: 9,
      startTableId: 0,
      startFieldId: 1,
      endTableId: 42,
      endFieldId: 0,
    });

    const { relationships, droppedRelationships } = normalize(document);

    expect(relationships).toHaveLength(1);
    expect(relationships[0].name).toBe("fk_posts_user_id_users");
    expect(droppedRelationships).toHaveLength(1);
  });
});

describe("normalizeDiagramIds — merging into a document that already has string ids", () => {
  it("leaves the existing half's relationship ids alone when its output is concatenated", () => {
    // The Modal MERGE branch's shape: the OPEN diagram is untouched, only the
    // imported half goes through here, and the concatenation must not renumber
    // anything. (The bug this replaced stamped `id: i` onto BOTH halves.)
    const existing = {
      tables: [{ id: "t-open", name: "open", fields: [{ id: "f-open", name: "id" }] }],
      relationships: [
        {
          id: "r-open",
          startTableId: "t-open",
          startFieldId: "f-open",
          endTableId: "t-open",
          endFieldId: "f-open",
        },
      ],
    };

    const imported = normalize(legacyDocument());
    const tables = [...existing.tables, ...imported.tables];
    const relationships = [...existing.relationships, ...imported.relationships];

    expect(relationships[0].id).toBe("r-open");
    expect(relationships[0].startTableId).toBe("t-open");
    expect(relationships.every((r) => typeof r.id === "string")).toBe(true);
    expect(new Set(relationships.map((r) => r.id)).size).toBe(relationships.length);
    // Every endpoint still names a table present in the merged document.
    const tableIds = new Set(tables.map((t) => t.id));
    expect(
      relationships.every((r) => tableIds.has(r.startTableId) && tableIds.has(r.endTableId)),
    ).toBe(true);
  });
});

describe("normalizeDiagramIds — degenerate input", () => {
  it("treats missing collections as empty", () => {
    expect(normalize({})).toEqual({ tables: [], relationships: [], droppedRelationships: [] });
    expect(normalize(undefined)).toEqual({
      tables: [],
      relationships: [],
      droppedRelationships: [],
    });
  });

  it("passes a table with no `fields` array through with only its id normalised", () => {
    const { tables } = normalize({ tables: [{ id: 0, name: "users" }] });

    expect(tables[0]).toEqual({ id: "gen0", name: "users" });
  });

  it("passes a non-object entity through unchanged rather than throwing", () => {
    const { tables, relationships } = normalize({ tables: [null, 7], relationships: ["nope"] });

    expect(tables).toEqual([null, 7]);
    expect(relationships).toEqual(["nope"]);
  });

  it("LAST DUPLICATE WINS for two tables sharing an old id", () => {
    const document = {
      tables: [
        { id: 0, name: "first", fields: [{ id: 0, name: "a" }] },
        { id: 0, name: "second", fields: [{ id: 0, name: "b" }] },
      ],
      relationships: [{ id: 0, startTableId: 0, startFieldId: 0, endTableId: 0, endFieldId: 0 }],
    };

    const { tables, relationships } = normalize(document);

    expect(relationships[0].startTableId).toBe(tables[1].id);
    expect(relationships[0].startFieldId).toBe(tables[1].fields[0].id);
  });
});
