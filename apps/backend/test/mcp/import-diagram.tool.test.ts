// `import_diagram`: the tool whose whole job is a payload nobody validated.
//
// WHAT IS WORTH TESTING HERE, and it is not the reducer (diagram-core owns that)
// nor the commit invariant (../diagram-state/commit-invariant.test.ts): this tool
// is the only place that can TELL THE CALLER what the import silently changed.
// The domain deliberately repairs rather than refuses — it re-mints legacy ids,
// DROPS relationships whose endpoints do not resolve, and RESOLVES enums/types
// away on a dialect that cannot model them — so a plain `{ success: true }` can
// hide a document that lost every foreign key. The assertions below are about
// that honesty: the counts describe the diagram that now exists, and every
// divergence from the payload comes back as a warning naming the entity.
//
// Constructed by hand with a fake client and a stub MCP context, like
// ./import-dbml.tool.test.ts.

import { beforeEach, describe, expect, it } from "vitest";
import { DB } from "@drawdb-mcp/diagram-core";
import type { Context } from "@rekog/mcp-nest";

import type { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import type { DrawDBClientService } from "../../src/drawdb";
import { ImportDiagramTool } from "../../src/mcp/primitives/essential/tools/import-diagram.tool";
import { FakeStore, makeService, seqIds } from "../diagram-state/helpers";

class FakeClient {
  readonly pushes: { command: string; params: unknown }[] = [];
  isConnected(): boolean {
    return false;
  }
  async push(command: string, params: unknown): Promise<void> {
    this.pushes.push({ command, params });
  }
}

const context = {
  reportProgress: async () => undefined,
} as unknown as Context;

interface ImportResult {
  success: boolean;
  imported: {
    database: string;
    tableCount: number;
    relationshipCount: number;
    noteCount: number;
    areaCount: number;
    enumCount: number;
    typeCount: number;
  };
  warnings?: string[];
}

/** One table with one field, ids as given. */
function table(id: unknown, name: string, fieldId: unknown, fieldName: string) {
  return {
    id,
    name,
    x: 0,
    y: 0,
    comment: "",
    indices: [],
    color: "#175e7a",
    fields: [
      {
        id: fieldId,
        name: fieldName,
        type: "INT",
        primary: false,
        unique: false,
        notNull: true,
        increment: false,
        default: "",
        check: "",
        comment: "",
      },
    ],
  };
}

function relationship(overrides: Record<string, unknown>) {
  return {
    id: "rel1",
    name: "fk_posts_author",
    startTableId: "posts",
    startFieldId: "posts_author",
    endTableId: "users",
    endFieldId: "users_id",
    cardinality: "many_to_one",
    updateConstraint: "No action",
    deleteConstraint: "No action",
    ...overrides,
  };
}

function document(overrides: Record<string, unknown> = {}) {
  return {
    database: DB.POSTGRES,
    tables: [
      table("users", "users", "users_id", "id"),
      table("posts", "posts", "posts_author", "author_id"),
    ],
    relationships: [relationship({})],
    areas: [],
    notes: [],
    enums: [],
    types: [],
    ...overrides,
  };
}

interface Harness {
  service: DiagramStateService;
  client: FakeClient;
  tool: ImportDiagramTool;
}

let h: Harness;
beforeEach(async () => {
  const service = await makeService(new FakeStore(), seqIds());
  const client = new FakeClient();
  h = {
    service,
    client,
    tool: new ImportDiagramTool(service, client as unknown as DrawDBClientService),
  };
});

function run(doc: unknown, clearCurrent = true): Promise<ImportResult> {
  return h.tool.importDiagram(
    { json: JSON.stringify(doc), clearCurrent },
    context,
  ) as Promise<ImportResult>;
}

describe("import_diagram: dropped relationships are reported", () => {
  it("warns, by NAME, about an edge whose endpoints do not resolve", async () => {
    // The dangling case: the relationship points at a table the payload never
    // defines. The import keeps both real tables and drops the edge.
    const result = await run(
      document({ relationships: [relationship({ endTableId: "ghost", endFieldId: "ghost_id" })] }),
    );

    expect(result.success).toBe(true);
    expect(h.service.getState().relationships).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toMatch(/1 relationship\(s\) were not imported/);
    // Named the way the caller wrote it, not with a nanoid this import never
    // minted.
    expect(result.warnings?.[0]).toContain("fk_posts_author");
    expect(result.warnings?.[0]).toMatch(/endpoints do not resolve/);
  });

  it("falls back to the payload's own id when the edge has no name", async () => {
    const result = await run(
      document({
        relationships: [relationship({ id: 7, name: "", endTableId: "ghost", endFieldId: "x" })],
      }),
    );

    expect(result.warnings?.[0]).toContain("id 7");
  });

  it("warns about a MIXED-QUOTING payload (the silent dangling edge)", async () => {
    // Numeric table ids with STRING endpoints naming them. Clear mode makes the
    // payload the whole universe, so `"0"` does not resolve to `0` — this used to
    // commit an edge pointing at nothing.
    const result = await run({
      ...document(),
      tables: [table(0, "users", 0, "id"), table(1, "posts", 0, "author_id")],
      relationships: [
        relationship({
          id: 0,
          startTableId: "1",
          startFieldId: "0",
          endTableId: "0",
          endFieldId: "0",
        }),
      ],
    });

    expect(result.success).toBe(true);
    expect(result.imported.relationshipCount).toBe(0);
    expect(result.warnings?.[0]).toMatch(/"0" is not 0/);
  });

  it("caps the names at five and counts the rest", async () => {
    const relationships = Array.from({ length: 8 }, (_, i) =>
      relationship({ id: `rel${i}`, name: `fk_${i}`, endTableId: "ghost", endFieldId: "x" }),
    );

    const result = await run(document({ relationships }));

    expect(result.warnings?.[0]).toMatch(/8 relationship\(s\) were not imported/);
    expect(result.warnings?.[0]).toContain("fk_0, fk_1, fk_2, fk_3, fk_4, … and 3 more");
    expect(result.warnings?.[0]).not.toContain("fk_5");
  });

  it("says NOTHING when every edge survives", async () => {
    const result = await run(document());

    expect(result.warnings).toBeUndefined();
    expect(h.service.getState().relationships).toHaveLength(1);
  });

  it("keeps a legacy numeric-id document's edge (normalised, not dropped)", async () => {
    // The bundled fix, from the tool's side: consistent numeric ids resolve, so
    // there is nothing to warn about.
    const result = await run({
      ...document(),
      tables: [table(0, "users", 0, "id"), table(1, "posts", 0, "author_id")],
      relationships: [
        relationship({ id: 0, startTableId: 1, startFieldId: 0, endTableId: 0, endFieldId: 0 }),
      ],
    });

    expect(result.warnings).toBeUndefined();
    expect(result.imported.relationshipCount).toBe(1);
  });
});

describe("import_diagram: counts describe the COMMITTED state", () => {
  it("reports what landed, not what the payload asked for", async () => {
    const result = await run(
      document({ relationships: [relationship({ endTableId: "ghost", endFieldId: "x" })] }),
    );

    // The payload asked for one relationship; the diagram holds none.
    expect(result.imported).toMatchObject({
      database: DB.POSTGRES,
      tableCount: 2,
      relationshipCount: 0,
    });
  });

  it("reports the EFFECTIVE dialect when the payload names none", async () => {
    // A clear-mode import with no `database` key lands on `generic`; echoing the
    // payload's `undefined` told the caller nothing.
    const result = await run({ tables: [], relationships: [] });

    expect(result.imported.database).toBe(DB.GENERIC);
  });

  it("counts the whole diagram after a MERGE, including untouched collections", async () => {
    await h.service.apply({ type: "setDatabase", database: DB.POSTGRES });
    await run(document());

    // Merge in only the notes: tables/relationships are untouched and still
    // counted, which is the documented rule (see import-warnings.ts).
    const merged = await run({ notes: [{ id: 0, title: "n", content: "", x: 0, y: 0 }] }, false);

    expect(merged.imported).toMatchObject({ tableCount: 2, relationshipCount: 1, noteCount: 1 });
  });
});

describe("import_diagram: dialect-resolved collections are reported", () => {
  it("warns about enums a dialect cannot model", async () => {
    const result = await run(
      document({
        database: DB.MYSQL,
        relationships: [],
        enums: [{ name: "role", values: ["admin"] }],
      }),
    );

    expect(result.success).toBe(true);
    expect(result.imported.enumCount).toBe(0);
    expect(result.warnings?.[0]).toMatch(/1 enum\(s\) were not imported/);
    expect(result.warnings?.[0]).toMatch(/does not model enums/);
  });

  it("warns about custom types a dialect cannot model", async () => {
    const result = await run(
      document({
        database: DB.MYSQL,
        relationships: [],
        types: [{ name: "address", fields: [{ name: "city", type: "VARCHAR" }] }],
      }),
    );

    expect(result.imported.typeCount).toBe(0);
    expect(result.warnings?.[0]).toMatch(/1 custom type\(s\) were not imported/);
  });

  it("keeps both on postgresql, with no warning", async () => {
    const result = await run(
      document({
        enums: [{ name: "role", values: ["admin"] }],
        types: [{ name: "address", fields: [{ name: "city", type: "VARCHAR" }] }],
      }),
    );

    expect(result.imported).toMatchObject({ enumCount: 1, typeCount: 1 });
    expect(result.warnings).toBeUndefined();
  });

  it("collects EVERY divergence, not just the first", async () => {
    const result = await run(
      document({
        database: DB.MYSQL,
        relationships: [relationship({ endTableId: "ghost", endFieldId: "x" })],
        enums: [{ name: "role", values: ["admin"] }],
        types: [{ name: "address", fields: [{ name: "city", type: "VARCHAR" }] }],
      }),
    );

    expect(result.warnings).toHaveLength(3);
    expect(result.warnings?.join(" ")).toMatch(/relationship\(s\)/);
    expect(result.warnings?.join(" ")).toMatch(/enum\(s\)/);
    expect(result.warnings?.join(" ")).toMatch(/custom type\(s\)/);
  });
});

describe("import_diagram: the push and the failure paths", () => {
  it("pushes the RESULTING state as a full replacement", async () => {
    await run(document());

    expect(h.client.pushes).toHaveLength(1);
    expect(h.client.pushes[0]?.command).toBe("importDiagram");
    expect(h.client.pushes[0]?.params).toEqual({
      diagram: h.service.getState(),
      clearCurrent: true,
    });
  });

  it("rejects malformed JSON before touching the state", async () => {
    await expect(h.tool.importDiagram({ json: "{not json" }, context)).rejects.toThrow(
      /^Invalid JSON: /,
    );
    expect(h.service.getGeneration()).toBe(0);
  });

  it("rejects a non-object payload", async () => {
    await expect(h.tool.importDiagram({ json: "42" }, context)).rejects.toThrow(
      /must be a valid JSON object/,
    );
    expect(h.service.getGeneration()).toBe(0);
  });

  it("propagates the commit invariant's rejection (a state the wire cannot carry)", async () => {
    await expect(
      h.tool.importDiagram({ json: JSON.stringify({ notes: [{ id: 0 }] }) }, context),
    ).rejects.toMatchObject({ name: "DiagramCoreError", code: "VALIDATION" });
    expect(h.service.getGeneration()).toBe(0);
  });
});
