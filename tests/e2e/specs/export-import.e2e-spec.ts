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

async function buildCanonicalSchema(): Promise<void> {
  const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
  expect(setDb.success).toBe(true);

  const users = (await callTool("add_table", {
    name: "users",
    fields: [
      { name: "id", type: "SERIAL", primary: true, notNull: true },
      { name: "email", type: "VARCHAR", unique: true, notNull: true },
    ],
  })) as ToolResult;
  expect(users.success).toBe(true);

  const posts = (await callTool("add_table", {
    name: "posts",
    fields: [
      { name: "id", type: "SERIAL", primary: true, notNull: true },
      { name: "user_id", type: "INTEGER", notNull: true },
      { name: "title", type: "VARCHAR", notNull: true },
    ],
  })) as ToolResult;
  expect(posts.success).toBe(true);

  const usersIdField = (users.fieldIds ?? []).find((f) => f.name === "id");
  const postsUserIdField = (posts.fieldIds ?? []).find((f) => f.name === "user_id");
  expect(usersIdField).toBeDefined();
  expect(postsUserIdField).toBeDefined();

  const rel = (await callTool("add_relationship", {
    name: "fk_posts_user",
    startTableId: posts.tableId as string,
    startFieldId: postsUserIdField!.id,
    endTableId: users.tableId as string,
    endFieldId: usersIdField!.id,
    cardinality: "many_to_one",
  })) as ToolResult;
  expect(rel.success).toBe(true);
}

describe("Export/Import (SQL & DBML)", () => {
  it("smoke: tools/list includes export/import tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["export_sql", "export_dbml", "import_dbml"]));
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("exports SQL after building a schema", async () => {
      await buildCanonicalSchema();
      const exported = (await callTool("export_sql", {})) as ToolResult;
      expect(exported.success).toBe(true);
      const sql = (exported.sql ?? exported.data?.sql) as string;
      expect(typeof sql).toBe("string");
      expect(sql.length).toBeGreaterThan(0);
      expect(sql.toUpperCase()).toContain("CREATE TABLE");
    });

    it("exports DBML after building a schema", async () => {
      await buildCanonicalSchema();
      const exported = (await callTool("export_dbml", {})) as ToolResult;
      expect(exported.success).toBe(true);
      const dbml = (exported.dbml ?? exported.data?.dbml) as string;
      expect(typeof dbml).toBe("string");
      expect(dbml.length).toBeGreaterThan(0);
      expect(dbml.toLowerCase()).toContain("table");
    });

    it("imports DBML and creates expected tables", async () => {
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
      const imp = (await callTool("import_dbml", { dbml, clearCurrent: true })) as ToolResult;
      expect(imp.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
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

    beforeEach(async () => {
      await resetDiagram();
    });

    // Belt-and-braces only: `resetDiagram` already drops the database back to
    // `generic`, and both describes that follow set `postgresql` themselves. It
    // is here so the state is never left on whatever dialect happened to run
    // last, not because anything depends on it.
    afterAll(async () => {
      await resetDiagram();
      await callTool("set_database", { database: "postgresql" });
    });

    for (const { database, quote, contains, absent } of DIALECTS) {
      it(`exports the canonical schema and its foreign key (${database})`, async () => {
        // Builds users/posts + fk_posts_user under postgresql, then retargets:
        // `set_database` only changes the dialect, it does not touch the tables.
        await buildCanonicalSchema();
        const setDb = (await callTool("set_database", { database })) as ToolResult;
        expect(setDb.success).toBe(true);

        const exported = (await callTool("export_sql", {})) as ToolResult;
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

  /**
   * `export_dbml -> import_dbml -> export_dbml` must be IDEMPOTENT.
   *
   * REGRESSION PIN for importer defects that all hid behind half-by-half
   * coverage — the export was golden-filed and the parse was unit-tested, but
   * nothing asserted that the two COMPOSE (see
   * packages/diagram-core/src/codecs/dbml/import.ts for each note):
   *   - the referential actions were read off the crossed keys, so `ON DELETE
   *     SET NULL` came back as `ON DELETE RESTRICT`. Being an involution, it
   *     looked correct again after any EVEN number of trips;
   *   - the column type kept its arguments (`VARCHAR(255)` as the `type`, no
   *     `size`), which is a key into no datatype table and no dropdown option;
   *   - `unique` was inferred from `pk`, which moved the flag off the column
   *     that declared it and onto the primary key;
   *   - a NUMERIC `default` came back as a JS number, which `fieldSchema`
   *     (`z.string()`) refuses — so `import_dbml` failed outright on DBML this
   *     very tool had just written;
   *   - a column `check` was dropped in both directions at once, which is
   *     invisible to a fixed-point assertion and is why the column carrying one
   *     is also read back off the state below.
   *
   * The schema is built for exactly those: an explicitly sized type, a precision
   * pair, an unsized type, an enum-valued column, a column-level `unique` that is
   * NOT the primary key, a numeric / string / boolean default, a CHECK, a field
   * comment, a table comment, and a relationship whose two referential actions
   * differ (a symmetric pair survives a swap unnoticed).
   */
  describe("DBML round-trip stability", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    afterAll(async () => {
      await resetDiagram();
    });

    interface Field {
      name: string;
      type: string;
      size?: number | string;
      primary?: boolean;
      unique?: boolean;
      default?: string;
      check?: string;
      comment?: string;
    }

    /**
     * THE RELATIONSHIP IS NAMED `fk_posts_author_id_users` ON PURPOSE, and the
     * byte-identity assertion below DEPENDS on it: `fromDBML` discards whatever
     * `Ref` name the DBML carried and re-synthesises
     * `fk_<startTable>_<startField>_<endTable>` unconditionally, so a fixture
     * naming its relationship anything else would fail the FIRST trip. That is a
     * real first-trip normalisation this fixture cannot show — it is pinned
     * instead by "re-synthesises the relationship name once, then holds it" in
     * packages/diagram-core/test/codecs.test.ts, alongside the three others (the
     * boolean-default casing, several column checks collapsing into one AND-ed
     * expression, and a size the dialect does not render being dropped).
     */
    async function buildRoundTripSchema(): Promise<void> {
      expect(
        ((await callTool("set_database", { database: "postgresql" })) as ToolResult).success,
      ).toBe(true);
      expect(
        (
          (await callTool("add_enum", {
            name: "user_role",
            values: ["admin", "user"],
          })) as ToolResult
        ).success,
      ).toBe(true);

      const users = (await callTool("add_table", {
        name: "users",
        comment: "app users",
        fields: [
          { name: "id", type: "INTEGER", primary: true, notNull: true, increment: true },
          {
            name: "email",
            type: "VARCHAR",
            size: 255,
            notNull: true,
            unique: true,
            comment: "login",
          },
          { name: "balance", type: "DECIMAL", size: "10,2" },
          { name: "bio", type: "TEXT" },
          { name: "role", type: "USER_ROLE" },
          // A NUMERIC default (exported bare, parsed back as a JS number) plus a
          // CHECK, on one column.
          { name: "hits", type: "INTEGER", default: "0", check: "hits >= 0" },
          // A quoted default (VARCHAR `hasQuotes`), unquoted in the domain.
          { name: "status", type: "VARCHAR", size: 20, default: "active" },
          // LOWER-CASE on purpose: the parser lower-cases a boolean literal, so
          // `TRUE` would re-export as `true` and only settle from the second trip
          // on. That normalisation is accepted and pinned in
          // packages/diagram-core/test/codecs.test.ts.
          { name: "active", type: "BOOLEAN", default: "true" },
        ],
      })) as ToolResult;
      expect(users.success).toBe(true);

      const posts = (await callTool("add_table", {
        name: "posts",
        fields: [
          { name: "id", type: "INTEGER", primary: true, notNull: true, increment: true },
          { name: "author_id", type: "INTEGER" },
        ],
      })) as ToolResult;
      expect(posts.success).toBe(true);

      const usersId = (users.fieldIds ?? []).find((f) => f.name === "id");
      const postsAuthorId = (posts.fieldIds ?? []).find((f) => f.name === "author_id");
      expect(usersId).toBeDefined();
      expect(postsAuthorId).toBeDefined();

      const rel = (await callTool("add_relationship", {
        name: "fk_posts_author_id_users",
        startTableId: posts.tableId as string,
        startFieldId: postsAuthorId!.id,
        endTableId: users.tableId as string,
        endFieldId: usersId!.id,
        cardinality: "many_to_one",
        // Asymmetric ON PURPOSE.
        updateConstraint: "Restrict",
        deleteConstraint: "Set null",
      })) as ToolResult;
      expect(rel.success).toBe(true);
    }

    async function exportedDBML(): Promise<string> {
      const exported = (await callTool("export_dbml", {})) as ToolResult;
      expect(exported.success).toBe(true);
      return (exported.dbml ?? exported.data?.dbml) as string;
    }

    /** The `users` table's fields, off the exported JSON (the authoritative state). */
    async function usersFields(): Promise<Field[]> {
      const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      expect(exported.success).toBe(true);
      const state = JSON.parse(exported.json as string) as {
        tables: { name: string; fields: Field[] }[];
      };
      const users = state.tables.find((t) => t.name === "users");
      expect(users).toBeDefined();
      return users!.fields;
    }

    it("re-exports byte-identical DBML after importing its own export", async () => {
      await buildRoundTripSchema();
      const first = await exportedDBML();

      expect(
        ((await callTool("import_dbml", { dbml: first, clearCurrent: true })) as ToolResult)
          .success,
      ).toBe(true);
      const second = await exportedDBML();
      expect(second).toBe(first);

      // Once more: the constraint swap was an involution, so it only shows on
      // an ODD number of trips.
      expect(
        ((await callTool("import_dbml", { dbml: second, clearCurrent: true })) as ToolResult)
          .success,
      ).toBe(true);
      expect(await exportedDBML()).toBe(first);
    });

    it("keeps the referential actions the SQL export emits", async () => {
      await buildRoundTripSchema();
      const before = (await callTool("export_sql", {})) as ToolResult;
      const beforeSql = (before.sql ?? before.data?.sql) as string;
      expect(beforeSql).toContain("ON UPDATE RESTRICT ON DELETE SET NULL");

      await callTool("import_dbml", { dbml: await exportedDBML(), clearCurrent: true });

      const after = (await callTool("export_sql", {})) as ToolResult;
      const afterSql = (after.sql ?? after.data?.sql) as string;
      // The defect's signature: the pair comes back inverted.
      expect(afterSql).toContain("ON UPDATE RESTRICT ON DELETE SET NULL");
      expect(afterSql).not.toContain("ON UPDATE SET NULL ON DELETE RESTRICT");
    });

    it("keeps types, sizes, flags, defaults, checks and comments", async () => {
      await buildRoundTripSchema();
      const before = await usersFields();

      await callTool("import_dbml", { dbml: await exportedDBML(), clearCurrent: true });

      const shape = (fields: Field[]): unknown[] =>
        fields.map((f) => [
          f.name,
          f.type,
          f.size,
          f.primary === true,
          f.unique === true,
          f.default ?? "",
          f.check ?? "",
          f.comment ?? "",
        ]);
      expect(shape(await usersFields())).toEqual(shape(before));

      // Spelled out, so a failure names the defect rather than showing a diff.
      const after = await usersFields();
      expect(after.find((f) => f.name === "email")).toMatchObject({
        type: "VARCHAR",
        size: 255,
        unique: true,
        comment: "login",
      });
      expect(after.find((f) => f.name === "balance")).toMatchObject({
        type: "DECIMAL",
        size: "10,2",
      });
      expect(after.find((f) => f.name === "id")).toMatchObject({ primary: true, unique: false });
      // A STRING "0", not the number `@dbml/parse` hands back — the value that
      // used to make `import_dbml` reject the whole document.
      expect(after.find((f) => f.name === "hits")).toMatchObject({
        default: "0",
        check: "hits >= 0",
      });
      expect(after.find((f) => f.name === "status")).toMatchObject({ default: "active" });
      expect(after.find((f) => f.name === "active")).toMatchObject({ default: "true" });
    });

    it("keeps the table comment", async () => {
      await buildRoundTripSchema();

      await callTool("import_dbml", { dbml: await exportedDBML(), clearCurrent: true });

      const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      const state = JSON.parse(exported.json as string) as {
        tables: { name: string; comment: string }[];
      };
      expect(state.tables.find((t) => t.name === "users")?.comment).toBe("app users");
    });

    it("REPORTS the refs it could not import instead of losing them silently", async () => {
      // `fromDBML` skips a `<>` (many-to-many) ref — drawdb has no cardinality
      // for one — and a COMPOSITE foreign key, which `relationshipSchema` cannot
      // express (one column to one column). Both happen before the op payload
      // exists, so nothing downstream can notice: this assertion is the only
      // thing standing between the caller and an import that quietly dropped
      // half its foreign keys.
      const result = (await callTool("import_dbml", {
        dbml: `Table users {
  id integer [pk]
  handle varchar(40) [unique]
}

Table tags {
  a integer
  b integer

  indexes {
    (a, b) [pk]
  }
}

Table posts {
  id integer [pk]
  author_id integer
  ta integer
  tb integer
}

Ref: posts.author_id > users.id
Ref: posts.ta <> users.handle
Ref: posts.(ta, tb) > tags.(a, b)
`,
        clearCurrent: true,
      })) as ToolResult;

      expect(result.success).toBe(true);
      // The importable ref landed; the two unrepresentable ones did not.
      expect(result.imported).toMatchObject({ tableCount: 3, relationshipCount: 1 });
      const warnings = result.warnings as string[];
      expect(warnings).toHaveLength(2);
      expect(warnings.join("\n")).toContain("many-to-many");
      expect(warnings.join("\n")).toContain("composite (multi-column) foreign key");
      // Nothing stored the report itself.
      const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
      expect(JSON.parse(exported.json as string)).not.toHaveProperty("warnings");
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("exports canonical schema as expected SQL", async () => {
      await buildCanonicalSchema();
      const exported = (await callTool("export_sql", {})) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "export-import-canonical.sql");
    });

    it("exports canonical schema as expected DBML", async () => {
      await buildCanonicalSchema();
      const exported = (await callTool("export_dbml", {})) as ToolResult;
      const dbml = (exported.dbml ?? exported.data?.dbml) as string;
      assertMatchesFixture(dbml, "export-import-canonical.dbml");
    });
  });
});
