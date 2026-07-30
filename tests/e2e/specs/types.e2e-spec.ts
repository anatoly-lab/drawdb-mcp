import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  typeId?: string;
  summary?: { typeCount?: number; database?: string };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

describe("Types (PostgreSQL composite)", () => {
  it("smoke: tools/list includes expected type tools", () => {
    const tools = listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_type", "update_type", "delete_type"]));
  });

  describe("behavioral", () => {
    beforeEach(() => {
      resetDiagram();
      const setDb = callTool("set_database", { database: "postgresql" }) as ToolResult;
      expect(setDb.success).toBe(true);
    });

    it("adds a composite type with fields", () => {
      const add = callTool("add_type", {
        name: "address_type",
        fields: [
          { name: "street", type: "VARCHAR" },
          { name: "city", type: "VARCHAR" },
        ],
      }) as ToolResult;
      expect(add.success).toBe(true);
      expect(add.typeId !== undefined).toBe(true);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.typeCount).toBe(1);
    });

    it("updates a composite type", () => {
      const add = callTool("add_type", {
        name: "point_type",
        fields: [{ name: "x", type: "NUMERIC" }],
      }) as ToolResult;
      const typeId = String(add.typeId);

      const upd = callTool("update_type", {
        typeId,
        fields: [
          { name: "x", type: "NUMERIC" },
          { name: "y", type: "NUMERIC" },
        ],
      }) as ToolResult;
      expect(upd.success).toBe(true);
    });

    it("deletes a composite type", () => {
      const add = callTool("add_type", {
        name: "tmp_type",
        fields: [{ name: "val", type: "INTEGER" }],
      }) as ToolResult;
      const typeId = String(add.typeId);

      const del = callTool("delete_type", { typeId }) as ToolResult;
      expect(del.success).toBe(true);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.typeCount).toBe(0);
    });
  });

  // Same gate as enums (see specs/enums.e2e-spec.ts for the rationale), with the
  // capability table's one asymmetry pinned: `generic` HAS types but no enums,
  // transcribed verbatim from the GUI's `databases` table. A test that assumed
  // "enums and types travel together" would be wrong about the default dialect.
  describe("dialect capability gate", () => {
    beforeEach(() => {
      resetDiagram();
    });

    it("refuses add_type on a dialect that does not model custom types", () => {
      const setDb = callTool("set_database", { database: "mysql" }) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = callTool("add_type", {
        name: "address_type",
        fields: [{ name: "street", type: "VARCHAR" }],
      }) as ToolResult;
      expect(add.success).toBe(false);
      expect(String(add.message)).toMatch(/not supported/i);
      expect(String(add.message)).toMatch(/mysql/);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.typeCount).toBe(0);
    });

    it("allows add_type on the DEFAULT generic dialect (which has types, not enums)", () => {
      // `resetDiagram` leaves the diagram on `generic`; no set_database here on
      // purpose, that is the point of the test.
      const add = callTool("add_type", {
        name: "address_type",
        fields: [{ name: "street", type: "VARCHAR" }],
      }) as ToolResult;
      expect(add.success).toBe(true);

      const rejected = callTool("add_enum", { name: "role", values: ["admin"] }) as ToolResult;
      expect(rejected.success).toBe(false);
      expect(String(rejected.message)).toMatch(/not supported/i);
    });

    it("refuses a dialect switch that would orphan existing types", () => {
      callTool("set_database", { database: "postgresql" });
      const add = callTool("add_type", {
        name: "address_type",
        fields: [{ name: "street", type: "VARCHAR" }],
      }) as ToolResult;
      expect(add.success).toBe(true);

      const setDb = callTool("set_database", { database: "mysql" }) as ToolResult;
      expect(setDb.success).toBe(false);
      expect(String(setDb.message)).toMatch(/does not support custom types/i);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.database).toBe("postgresql");
      expect(diagram.summary?.typeCount).toBe(1);
    });
  });

  describe("golden-file", () => {
    beforeEach(() => {
      resetDiagram();
      callTool("set_database", { database: "postgresql" });
    });

    it("exports a composite type as expected SQL", () => {
      const add = callTool("add_type", {
        name: "contact_info",
        fields: [
          { name: "email", type: "VARCHAR" },
          { name: "phone", type: "VARCHAR" },
        ],
      }) as ToolResult;
      expect(add.success).toBe(true);

      const exported = callTool("export_sql", {}) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "types-canonical.sql");
    });
  });
});
