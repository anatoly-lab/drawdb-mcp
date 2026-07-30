import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  tableId?: string;
  fieldIds?: { name: string; id: string }[];
  relationshipId?: string;
  sql?: string;
  dbml?: string;
  database?: string;
  data?: { sql?: string; dbml?: string };
  summary?: { tableCount?: number; database?: string };
  [k: string]: unknown;
}

function buildCanonicalSchema(): void {
  const setDb = callTool("set_database", { database: "postgresql" }) as ToolResult;
  expect(setDb.success).toBe(true);

  const users = callTool("add_table", {
    name: "users",
    fields: [
      { name: "id", type: "SERIAL", primary: true, notNull: true },
      { name: "email", type: "VARCHAR", unique: true, notNull: true },
    ],
  }) as ToolResult;
  expect(users.success).toBe(true);

  const posts = callTool("add_table", {
    name: "posts",
    fields: [
      { name: "id", type: "SERIAL", primary: true, notNull: true },
      { name: "user_id", type: "INTEGER", notNull: true },
      { name: "title", type: "VARCHAR", notNull: true },
    ],
  }) as ToolResult;
  expect(posts.success).toBe(true);

  const usersIdField = (users.fieldIds ?? []).find((f) => f.name === "id");
  const postsUserIdField = (posts.fieldIds ?? []).find((f) => f.name === "user_id");
  expect(usersIdField).toBeDefined();
  expect(postsUserIdField).toBeDefined();

  const rel = callTool("add_relationship", {
    name: "fk_posts_user",
    startTableId: posts.tableId as string,
    startFieldId: postsUserIdField!.id,
    endTableId: users.tableId as string,
    endFieldId: usersIdField!.id,
    cardinality: "many_to_one",
  }) as ToolResult;
  expect(rel.success).toBe(true);
}

describe("Export/Import (SQL & DBML)", () => {
  it("smoke: tools/list includes export/import tools", () => {
    const tools = listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["export_sql", "export_dbml", "import_dbml"]));
  });

  describe("behavioral", () => {
    beforeEach(() => {
      resetDiagram();
    });

    it("exports SQL after building a schema", () => {
      buildCanonicalSchema();
      const exported = callTool("export_sql", {}) as ToolResult;
      expect(exported.success).toBe(true);
      const sql = (exported.sql ?? exported.data?.sql) as string;
      expect(typeof sql).toBe("string");
      expect(sql.length).toBeGreaterThan(0);
      expect(sql.toUpperCase()).toContain("CREATE TABLE");
    });

    it("exports DBML after building a schema", () => {
      buildCanonicalSchema();
      const exported = callTool("export_dbml", {}) as ToolResult;
      expect(exported.success).toBe(true);
      const dbml = (exported.dbml ?? exported.data?.dbml) as string;
      expect(typeof dbml).toBe("string");
      expect(dbml.length).toBeGreaterThan(0);
      expect(dbml.toLowerCase()).toContain("table");
    });

    it("imports DBML and creates expected tables", () => {
      const dbml = `
Table users {
  id integer [pk]
  email varchar [unique, not null]
}

Table posts {
  id integer [pk]
  user_id integer [ref: > users.id]
  title varchar [not null]
}
      `.trim();
      const imp = callTool("import_dbml", { dbml, clearCurrent: true }) as ToolResult;
      expect(imp.success).toBe(true);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.tableCount ?? 0).toBeGreaterThanOrEqual(2);
    });
  });

  /**
   * REGRESSION PIN for the `export_sql` dialect bug.
   *
   * These five generators used to read the diagram's `references` key and
   * nothing else, while the backend's authoritative state carries
   * `relationships` — so every call below came back `success: false` with a
   * TypeError from inside the codec, and `postgresql` was the only dialect that
   * exported at all. `exportSQL` now reconciles the two keys ONCE, before it
   * dispatches (`withForeignKeys` in
   * packages/diagram-core/src/codecs/sql/shared.ts).
   *
   * Assertions stay deliberately loose — the FK clause's identifier quoting is
   * the one thing that differs per dialect, so that plus "it is a FOREIGN KEY
   * referencing users" is what gets pinned, not whitespace or statement order.
   */
  describe("foreign keys per dialect", () => {
    interface Dialect {
      /** `set_database` value. */
      database: string;
      /** How this dialect quotes an identifier. */
      quote: (name: string) => string;
      /** Dialect-specific markers that must appear. */
      contains: string[];
      /** ...and must not. */
      absent: string[];
    }

    const backtick = (name: string): string => `\`${name}\``;
    const dquote = (name: string): string => `"${name}"`;
    const bracket = (name: string): string => `[${name}]`;

    const DIALECTS: Dialect[] = [
      { database: "mysql", quote: backtick, contains: ["ALTER TABLE"], absent: [] },
      { database: "mariadb", quote: backtick, contains: ["ALTER TABLE"], absent: [] },
      // SQLite inlines its FKs inside CREATE TABLE (the `getInlineFK` path) and
      // therefore emits no ALTER at all.
      { database: "sqlite", quote: dquote, contains: [], absent: ["ALTER TABLE"] },
      { database: "transactsql", quote: bracket, contains: ["ALTER TABLE", "GO"], absent: [] },
      // Oracle is the only dialect that names the constraint.
      {
        database: "oraclesql",
        quote: dquote,
        contains: ["ALTER TABLE", "ADD CONSTRAINT"],
        absent: [],
      },
    ];

    beforeEach(() => {
      resetDiagram();
    });

    // Belt-and-braces only: `resetDiagram` already drops the database back to
    // `generic`, and both describes that follow set `postgresql` themselves. It
    // is here so the state is never left on whatever dialect happened to run
    // last, not because anything depends on it.
    afterAll(() => {
      resetDiagram();
      callTool("set_database", { database: "postgresql" });
    });

    for (const { database, quote, contains, absent } of DIALECTS) {
      it(`exports the canonical schema and its foreign key (${database})`, () => {
        // Builds users/posts + fk_posts_user under postgresql, then retargets:
        // `set_database` only changes the dialect, it does not touch the tables.
        buildCanonicalSchema();
        const setDb = callTool("set_database", { database }) as ToolResult;
        expect(setDb.success).toBe(true);

        const exported = callTool("export_sql", {}) as ToolResult;
        expect(exported.success).toBe(true);
        expect(exported.database).toBe(database);

        const sql = (exported.sql ?? exported.data?.sql) as string;
        expect(typeof sql).toBe("string");
        expect(sql.length).toBeGreaterThan(0);
        // MariaDB emits `CREATE OR REPLACE TABLE`; every other dialect's
        // variant (`IF NOT EXISTS`, plain) contains the contiguous phrase.
        expect(sql.toUpperCase()).toMatch(/CREATE (OR REPLACE )?TABLE/);

        // The FK itself: `posts.user_id` -> `users`, with both constraints.
        expect(sql).toContain("FOREIGN KEY");
        expect(sql.toUpperCase()).toContain("REFERENCES");
        expect(sql).toContain(quote("user_id"));
        expect(sql).toContain(quote("users"));
        expect(sql.toUpperCase()).toContain("ON UPDATE");
        expect(sql.toUpperCase()).toContain("ON DELETE");

        for (const marker of contains) {
          expect(sql).toContain(marker);
        }
        for (const marker of absent) {
          expect(sql).not.toContain(marker);
        }
      });
    }
  });

  describe("golden-file", () => {
    beforeEach(() => {
      resetDiagram();
    });

    it("exports canonical schema as expected SQL", () => {
      buildCanonicalSchema();
      const exported = callTool("export_sql", {}) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "export-import-canonical.sql");
    });

    it("exports canonical schema as expected DBML", () => {
      buildCanonicalSchema();
      const exported = callTool("export_dbml", {}) as ToolResult;
      const dbml = (exported.dbml ?? exported.data?.dbml) as string;
      assertMatchesFixture(dbml, "export-import-canonical.dbml");
    });
  });
});
