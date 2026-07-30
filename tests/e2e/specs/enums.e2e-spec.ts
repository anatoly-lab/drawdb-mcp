import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  enumId?: string;
  summary?: { enumCount?: number; database?: string };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

describe("Enums", () => {
  it("smoke: tools/list includes expected enum tools", () => {
    const tools = listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_enum", "update_enum", "delete_enum"]));
  });

  describe("behavioral", () => {
    beforeEach(() => {
      resetDiagram();
      const setDb = callTool("set_database", { database: "postgresql" }) as ToolResult;
      expect(setDb.success).toBe(true);
    });

    it("adds an enum with values", () => {
      const add = callTool("add_enum", {
        name: "user_status",
        values: ["pending", "active", "suspended"],
      }) as ToolResult;
      expect(add.success).toBe(true);
      expect(add.enumId !== undefined).toBe(true);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.enumCount).toBe(1);
    });

    it("updates enum values", () => {
      const add = callTool("add_enum", {
        name: "priority",
        values: ["low", "high"],
      }) as ToolResult;
      const enumId = String(add.enumId);

      const upd = callTool("update_enum", {
        enumId,
        values: ["low", "medium", "high"],
      }) as ToolResult;
      expect(upd.success).toBe(true);
    });

    it("deletes an enum", () => {
      const add = callTool("add_enum", {
        name: "role",
        values: ["admin", "user"],
      }) as ToolResult;
      const enumId = String(add.enumId);

      const del = callTool("delete_enum", { enumId }) as ToolResult;
      expect(del.success).toBe(true);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.enumCount).toBe(0);
    });
  });

  // The capability gate. drawdb models enums as first-class PostgreSQL objects:
  // the GUI only mounts the Enums tab for a dialect whose `hasEnums` is true, and
  // its autosave only persists the key for one. So an enum created on a MySQL
  // diagram used to be a GHOST — an entity the user could not see, edit or
  // delete, which the next GUI-driven save silently dropped behind the AI's back.
  // The domain now refuses to create it (`UNSUPPORTED` -> the tool errors), and
  // refuses a dialect switch that would orphan enums that already exist.
  //
  // A FAILED TOOL CALL IS NOT A THROW here: the MCP layer answers `isError`, and
  // `callTool` surfaces that as `{ success: false, message }` (see
  // helpers/mcp.ts). Assert on both — a spec that only checked `success` would
  // pass just as happily on an unrelated failure.
  describe("dialect capability gate", () => {
    beforeEach(() => {
      resetDiagram();
    });

    it("refuses add_enum on a dialect that does not model enums", () => {
      const setDb = callTool("set_database", { database: "mysql" }) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = callTool("add_enum", { name: "user_role", values: ["admin"] }) as ToolResult;
      expect(add.success).toBe(false);
      expect(String(add.message)).toMatch(/not supported/i);
      expect(String(add.message)).toMatch(/mysql/);

      // Nothing was committed, and the diagram is still readable.
      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.enumCount).toBe(0);
    });

    it("accepts the same add_enum once the dialect supports it", () => {
      // The refusal is about the DIALECT, not the payload — same arguments, same
      // diagram, different `database`.
      callTool("set_database", { database: "mysql" });
      expect(
        (callTool("add_enum", { name: "user_role", values: ["admin"] }) as ToolResult).success,
      ).toBe(false);

      const setDb = callTool("set_database", { database: "postgresql" }) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = callTool("add_enum", { name: "user_role", values: ["admin"] }) as ToolResult;
      expect(add.success).toBe(true);
      expect((callTool("get_diagram", {}) as ToolResult).summary?.enumCount).toBe(1);
    });

    it("refuses a dialect switch that would orphan existing enums", () => {
      callTool("set_database", { database: "postgresql" });
      expect(
        (callTool("add_enum", { name: "user_role", values: ["admin"] }) as ToolResult).success,
      ).toBe(true);

      const setDb = callTool("set_database", { database: "mysql" }) as ToolResult;
      expect(setDb.success).toBe(false);
      expect(String(setDb.message)).toMatch(/does not support enums/i);

      // The refusal left BOTH halves alone — this is the case where a stripping
      // implementation would have deleted the user's enums as a side effect of a
      // metadata edit.
      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.database).toBe("postgresql");
      expect(diagram.summary?.enumCount).toBe(1);
    });

    it("drops enums an imported diagram's dialect cannot hold", () => {
      // An IMPORT resolves instead of refusing: a whole document is arriving,
      // usually from somewhere that never had a dialect to agree with, and
      // throwing away its tables over a collection the target cannot render
      // would make the import useless. The enums simply do not survive.
      const imp = callTool("import_diagram", {
        json: JSON.stringify({
          database: "mysql",
          tables: [],
          relationships: [],
          areas: [],
          notes: [],
          enums: [{ name: "user_role", values: ["admin", "member"] }],
          types: [],
        }),
        clearCurrent: true,
      }) as ToolResult;
      expect(imp.success).toBe(true);

      const diagram = callTool("get_diagram", {}) as ToolResult;
      expect(diagram.summary?.database).toBe("mysql");
      expect(diagram.summary?.enumCount).toBe(0);
    });
  });

  describe("golden-file", () => {
    beforeEach(() => {
      resetDiagram();
      callTool("set_database", { database: "postgresql" });
    });

    it("exports an enum as expected SQL", () => {
      const add = callTool("add_enum", {
        name: "order_status",
        values: ["placed", "paid", "shipped", "delivered", "cancelled"],
      }) as ToolResult;
      expect(add.success).toBe(true);

      const exported = callTool("export_sql", {}) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "enums-canonical.sql");
    });
  });
});
