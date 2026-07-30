import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture, loadFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  warnings?: string[];
  imported?: { tableCount?: number; relationshipCount?: number };
  json?: string;
  summary?: {
    tableCount?: number;
    relationshipCount?: number;
    areaCount?: number;
    noteCount?: number;
    enumCount?: number;
    typeCount?: number;
    database?: string;
  };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

/** A pre-nanoid diagram: numeric table, field and relationship ids. */
const LEGACY_NUMERIC_DIAGRAM = {
  database: "postgresql",
  tables: [
    {
      id: 0,
      name: "users",
      x: 0,
      y: 0,
      comment: "",
      indices: [],
      color: "#175e7a",
      fields: [
        {
          id: 0,
          name: "id",
          type: "INT",
          primary: true,
          unique: true,
          notNull: true,
          increment: true,
          default: "",
          check: "",
          comment: "",
        },
      ],
    },
    {
      id: 1,
      name: "posts",
      x: 300,
      y: 0,
      comment: "",
      indices: [],
      color: "#175e7a",
      fields: [
        // NOTE the field id restarts at 0 in this table too — legacy field ids
        // are table-local, which is the trap id normalisation has to handle.
        {
          id: 0,
          name: "author_id",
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
    },
  ],
  relationships: [
    {
      id: 0,
      name: "fk_posts_author",
      startTableId: 1,
      startFieldId: 0,
      endTableId: 0,
      endFieldId: 0,
      cardinality: "many_to_one",
      updateConstraint: "No action",
      deleteConstraint: "No action",
    },
  ],
  areas: [],
  notes: [],
  enums: [],
  types: [],
};

describe("Diagram", () => {
  it("smoke: tools/list includes expected diagram tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["get_diagram", "import_diagram", "export_diagram"]),
    );
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("returns an empty diagram after reset", async () => {
      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.tableCount).toBe(0);
      expect(diagram.summary?.relationshipCount).toBe(0);
    });

    it("imports a diagram and replaces state", async () => {
      const fixtureJson = loadFixture("diagram-canonical.json");
      const imp = (await callTool("import_diagram", {
        json: fixtureJson,
        clearCurrent: true,
      })) as ToolResult;
      expect(imp.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.tableCount).toBeGreaterThan(0);
    });

    it("export_diagram returns parseable JSON", async () => {
      const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      expect(exported.success).toBe(true);
      expect(typeof exported.json).toBe("string");
      const parsed = JSON.parse(exported.json as string) as Record<string, unknown>;
      expect(parsed).toHaveProperty("tables");
      expect(parsed).toHaveProperty("relationships");
    });

    it("export_diagram summarises every collection its JSON carries", async () => {
      // The summary is a table of contents for `json`, so a collection that is
      // in the payload but not in the counts is a hole: `enums`/`types` were
      // missing, which made a PostgreSQL export look empty of both.
      await callTool("set_database", { database: "postgresql" });
      await callTool("add_enum", { name: "user_role", values: ["admin", "user"] });
      await callTool("add_type", { name: "address", fields: [{ name: "city", type: "VARCHAR" }] });

      const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      const payload = JSON.parse(exported.json as string) as {
        enums: unknown[];
        types: unknown[];
      };

      expect(exported.summary?.enumCount).toBe(payload.enums.length);
      expect(exported.summary?.typeCount).toBe(payload.types.length);
      expect(exported.summary?.enumCount).toBe(1);
      expect(exported.summary?.typeCount).toBe(1);
    });

    it("round-trips export -> import -> export to the same JSON", async () => {
      await callTool("add_table", {
        name: "roundtrip",
        fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
      });
      const first = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      const firstJson = first.json as string;

      const imp = (await callTool("import_diagram", {
        json: firstJson,
        clearCurrent: true,
      })) as ToolResult;
      expect(imp.success).toBe(true);

      const second = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      expect(second.json).toBe(firstJson);
    });
  });

  // The `database` field is the one value the state schema closes: it INDEXES the
  // datatype and capability tables, so an unrecognised dialect is not an extra
  // the app can ignore — it silently degrades every downstream lookup at once (no
  // column types, an empty SQL export, no capability the enum/type gate can
  // reason about). A rejected import is the answer; the tool surfaces it as
  // `{ success: false, message }` (see helpers/mcp.ts).
  describe("dialect validation", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("rejects an import naming a dialect drawdb does not have", async () => {
      const imp = (await callTool("import_diagram", {
        json: JSON.stringify({ ...LEGACY_NUMERIC_DIAGRAM, database: "duckdb" }),
        clearCurrent: true,
      })) as ToolResult;

      expect(imp.success).toBe(false);
      // The message names the offending key and every legal value, so the caller
      // can fix it without reading the source.
      expect(String(imp.message)).toMatch(/database/);
      expect(String(imp.message)).toMatch(/postgresql/);

      // Nothing was committed: the diagram is still the empty one, and still
      // readable (a rejected write must not leave the store unusable).
      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.tableCount).toBe(0);
      expect(diagram.summary?.database).toBe("generic");
    });

    it("cannot even submit a bogus dialect through set_database", async () => {
      // Different layer, deliberately: `set_database`'s own `@Tool` parameter is
      // already a `z.enum` of the seven ids, so this is refused at the MCP INPUT
      // boundary and never reaches the domain. The envelope of an input-schema
      // rejection is the transport's, not a tool result, so all this can pin is
      // "did not succeed, changed nothing" — the domain-level version of the
      // same guard is the import test above.
      const setDb = (await callTool("set_database", { database: "duckdb" })) as ToolResult;
      expect(setDb.success).not.toBe(true);

      expect(((await callTool("get_diagram", {})) as ToolResult).summary?.database).toBe("generic");
    });
  });

  // Legacy documents are the reason the import payload's schema is loose at all:
  // seeded templates, IndexedDB rows written by an old build and any JSON
  // exported before the nanoid id change all carry NUMERIC ids, which the state
  // schema (and therefore the wire) refuses. The reducer re-mints them instead of
  // failing the import.
  describe("legacy id normalisation", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("imports a numeric-id diagram and re-points its relationship", async () => {
      const imp = (await callTool("import_diagram", {
        json: JSON.stringify(LEGACY_NUMERIC_DIAGRAM),
        clearCurrent: true,
      })) as ToolResult;
      expect(imp.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.tableCount).toBe(2);
      // THE PART A "STRINGIFY EVERY ID" FIX WOULD HAVE LOST: the relationship
      // survived, so its endpoints resolved to the re-minted ids.
      expect(diagram.summary?.relationshipCount).toBe(1);

      // Every id is a string now, and the SQL export (which walks the
      // relationship endpoints) still renders the foreign key.
      const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      const state = JSON.parse(exported.json as string) as {
        tables: { id: unknown; fields: { id: unknown }[] }[];
        relationships: { startTableId: unknown; endTableId: unknown }[];
      };
      for (const table of state.tables) {
        expect(typeof table.id).toBe("string");
        for (const f of table.fields) expect(typeof f.id).toBe("string");
      }
      const tableIds = state.tables.map((t) => t.id);
      expect(tableIds).toContain(state.relationships[0]?.startTableId);
      expect(tableIds).toContain(state.relationships[0]?.endTableId);

      const sql = (await callTool("export_sql", {})) as ToolResult;
      expect(String(sql.sql ?? sql.data?.sql)).toMatch(/FOREIGN KEY/i);
    });

    it("reports the relationships it could NOT keep", async () => {
      // The import repairs what it can and drops what it cannot — an endpoint
      // naming a table the payload never defines is unrepairable. A silent drop
      // would leave a caller (usually an AI) believing it had created a foreign
      // key, so the tool warns and names the edge.
      const dangling = {
        ...LEGACY_NUMERIC_DIAGRAM,
        relationships: [
          { ...LEGACY_NUMERIC_DIAGRAM.relationships[0], name: "fk_to_nowhere", endTableId: 99 },
        ],
      };

      const imp = (await callTool("import_diagram", {
        json: JSON.stringify(dangling),
        clearCurrent: true,
      })) as ToolResult;

      expect(imp.success).toBe(true);
      // The counts describe the diagram that now exists, not the payload.
      expect(imp.imported?.tableCount).toBe(2);
      expect(imp.imported?.relationshipCount).toBe(0);
      expect(imp.warnings?.join(" ")).toMatch(/1 relationship\(s\) were not imported/);
      expect(imp.warnings?.join(" ")).toContain("fk_to_nowhere");

      expect(((await callTool("get_diagram", {})) as ToolResult).summary?.relationshipCount).toBe(
        0,
      );
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("imports canonical diagram fixture and exports matching SQL", async () => {
      const fixtureJson = loadFixture("diagram-canonical.json");
      const imp = (await callTool("import_diagram", {
        json: fixtureJson,
        clearCurrent: true,
      })) as ToolResult;
      expect(imp.success).toBe(true);

      const exported = (await callTool("export_sql", {})) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "diagram-canonical.sql");
    });
  });
});
