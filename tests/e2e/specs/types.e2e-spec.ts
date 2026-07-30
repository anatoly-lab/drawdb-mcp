import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  typeId?: string;
  json?: string;
  summary?: { typeCount?: number; database?: string };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

interface ExportedType {
  id: string;
  name: string;
  fields: { id?: string; name: string; type: string }[];
}

/**
 * The composite types the backend actually holds.
 *
 * `get_diagram` reports only a `typeCount`, so it cannot tell "refused the edit"
 * from "applied it to the wrong type". `export_diagram` serialises the whole
 * authoritative state, which can.
 */
async function readTypes(): Promise<ExportedType[]> {
  const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
  expect(exported.success).toBe(true);
  const diagram = JSON.parse(String(exported.json)) as { types?: ExportedType[] };
  return diagram.types ?? [];
}

describe("Types (PostgreSQL composite)", () => {
  it("smoke: tools/list includes expected type tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_type", "update_type", "delete_type"]));
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
      const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
      expect(setDb.success).toBe(true);
    });

    it("adds a composite type with fields", async () => {
      const add = (await callTool("add_type", {
        name: "address_type",
        fields: [
          { name: "street", type: "VARCHAR" },
          { name: "city", type: "VARCHAR" },
        ],
      })) as ToolResult;
      expect(add.success).toBe(true);
      expect(add.typeId !== undefined).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.typeCount).toBe(1);
    });

    it("updates a composite type", async () => {
      const add = (await callTool("add_type", {
        name: "point_type",
        fields: [{ name: "x", type: "NUMERIC" }],
      })) as ToolResult;
      const typeId = String(add.typeId);

      const upd = (await callTool("update_type", {
        typeId,
        fields: [
          { name: "x", type: "NUMERIC" },
          { name: "y", type: "NUMERIC" },
        ],
      })) as ToolResult;
      expect(upd.success).toBe(true);
    });

    it("deletes a composite type", async () => {
      const add = (await callTool("add_type", {
        name: "tmp_type",
        fields: [{ name: "val", type: "INTEGER" }],
      })) as ToolResult;
      const typeId = String(add.typeId);

      const del = (await callTool("delete_type", { typeId })) as ToolResult;
      expect(del.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.typeCount).toBe(0);
    });
  });

  // Same gate as enums (see specs/enums.e2e-spec.ts for the rationale), with the
  // capability table's one asymmetry pinned: `generic` HAS types but no enums,
  // transcribed verbatim from the GUI's `databases` table. A test that assumed
  // "enums and types travel together" would be wrong about the default dialect.
  describe("dialect capability gate", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("refuses add_type on a dialect that does not model custom types", async () => {
      const setDb = (await callTool("set_database", { database: "mysql" })) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = (await callTool("add_type", {
        name: "address_type",
        fields: [{ name: "street", type: "VARCHAR" }],
      })) as ToolResult;
      expect(add.success).toBe(false);
      expect(String(add.message)).toMatch(/not supported/i);
      expect(String(add.message)).toMatch(/mysql/);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.typeCount).toBe(0);
    });

    it("allows add_type on the DEFAULT generic dialect (which has types, not enums)", async () => {
      // `resetDiagram` leaves the diagram on `generic`; no set_database here on
      // purpose, that is the point of the test.
      const add = (await callTool("add_type", {
        name: "address_type",
        fields: [{ name: "street", type: "VARCHAR" }],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const rejected = (await callTool("add_enum", {
        name: "role",
        values: ["admin"],
      })) as ToolResult;
      expect(rejected.success).toBe(false);
      expect(String(rejected.message)).toMatch(/not supported/i);
    });

    it("refuses a dialect switch that would orphan existing types", async () => {
      await callTool("set_database", { database: "postgresql" });
      const add = (await callTool("add_type", {
        name: "address_type",
        fields: [{ name: "street", type: "VARCHAR" }],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const setDb = (await callTool("set_database", { database: "mysql" })) as ToolResult;
      expect(setDb.success).toBe(false);
      expect(String(setDb.message)).toMatch(/does not support custom types/i);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.database).toBe("postgresql");
      expect(diagram.summary?.typeCount).toBe(1);
    });
  });

  // `update_type` used to be a write that could not fail: the core reducer
  // treated an unknown id as a silent no-op (GUI parity), so the tool answered
  // `Type <id> updated successfully` having changed nothing.
  //
  // TYPES ARE THE ONE ENTITY WITH TWO ADDRESSING MODES, and only one of them can
  // ever arrive here: `TypesContextProvider` reads a NUMERIC id as an array
  // index for TypeField.jsx's benefit, but nothing on the wire can express that
  // (op ids are `z.string()`), so over MCP an id is always a nanoid — and "0" is
  // an unknown one, not "the first type". The `"0"` case below is what pins that.
  //
  // See specs/tables.e2e-spec.ts for why `{ success: false, message }` and not a
  // throw is what a refusal looks like from here.
  describe("unknown-id rejection", () => {
    beforeEach(async () => {
      await resetDiagram();
      await callTool("set_database", { database: "postgresql" });
    });

    it("refuses update_type for a bogus typeId", async () => {
      const add = (await callTool("add_type", {
        name: "point_type",
        fields: [{ name: "x", type: "NUMERIC" }],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const upd = (await callTool("update_type", {
        typeId: "nosuchtype",
        fields: [
          { name: "x", type: "NUMERIC" },
          { name: "y", type: "NUMERIC" },
        ],
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);

      // No partial write: the real type kept its name AND its single field, even
      // though a `fields` update is the one payload shape that rewrites the whole
      // field list. That the refusal also does not CONSUME the id generator on
      // its way out is not observable from here (ids are nanoids, and this reads
      // names); it is pinned by "rejects an unknown id WITHOUT consuming the id
      // generator" in packages/diagram-core/test/types.test.ts.
      const types = await readTypes();
      expect(types.map((t) => t.name)).toEqual(["point_type"]);
      expect(types[0]?.fields.map((f) => f.name)).toEqual(["x"]);
    });

    it("refuses a numeric-looking typeId: over MCP an id is never an index", async () => {
      const add = (await callTool("add_type", {
        name: "point_type",
        fields: [{ name: "x", type: "NUMERIC" }],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const upd = (await callTool("update_type", { typeId: "0", name: "byIndex" })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);
      expect((await readTypes()).map((t) => t.name)).toEqual(["point_type"]);
    });

    it("accepts the same update once the id is the real one", async () => {
      // The refusal is about the ADDRESS, not the payload.
      const add = (await callTool("add_type", {
        name: "point_type",
        fields: [{ name: "x", type: "NUMERIC" }],
      })) as ToolResult;
      const typeId = String(add.typeId);
      const fields = [
        { name: "x", type: "NUMERIC" },
        { name: "y", type: "NUMERIC" },
      ];
      expect(
        ((await callTool("update_type", { typeId: "nosuchtype", fields })) as ToolResult).success,
      ).toBe(false);

      expect(((await callTool("update_type", { typeId, fields })) as ToolResult).success).toBe(
        true,
      );
      expect((await readTypes())[0]?.fields.map((f) => f.name)).toEqual(["x", "y"]);
    });

    it("refuses update_type for a type that was deleted", async () => {
      const add = (await callTool("add_type", {
        name: "tmp_type",
        fields: [{ name: "val", type: "INTEGER" }],
      })) as ToolResult;
      const typeId = String(add.typeId);
      expect(((await callTool("delete_type", { typeId })) as ToolResult).success).toBe(true);

      const upd = (await callTool("update_type", { typeId, name: "renamed" })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);
      expect(await readTypes()).toEqual([]);
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
      await callTool("set_database", { database: "postgresql" });
    });

    it("exports a composite type as expected SQL", async () => {
      const add = (await callTool("add_type", {
        name: "contact_info",
        fields: [
          { name: "email", type: "VARCHAR" },
          { name: "phone", type: "VARCHAR" },
        ],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const exported = (await callTool("export_sql", {})) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "types-canonical.sql");
    });
  });
});
