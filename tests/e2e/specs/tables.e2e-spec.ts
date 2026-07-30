import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  tableId?: string;
  table?: { name?: string; color?: string; fields?: unknown[] };
  summary?: { fieldCount?: number };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

describe("Tables", () => {
  it("smoke: tools/list includes expected table tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["add_table", "update_table", "delete_table", "get_table"]),
    );
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("adds a table and retrieves it by name", async () => {
      const add = (await callTool("add_table", {
        name: "users",
        fields: [{ name: "id", type: "INTEGER", primary: true, increment: true, notNull: true }],
      })) as ToolResult;
      expect(add.success).toBe(true);
      expect(typeof add.tableId).toBe("string");

      const got = (await callTool("get_table", { tableName: "users" })) as ToolResult;
      expect(got.success).toBe(true);
      expect(got.table?.name).toBe("users");
    });

    it("updates a table name", async () => {
      const add = (await callTool("add_table", { name: "old_name" })) as ToolResult;
      expect(add.success).toBe(true);
      const tableId = add.tableId as string;

      const upd = (await callTool("update_table", {
        tableId,
        name: "new_name",
      })) as ToolResult;
      expect(upd.success).toBe(true);

      const got = (await callTool("get_table", { tableId })) as ToolResult;
      expect(got.success).toBe(true);
      expect(got.table?.name).toBe("new_name");
    });

    it("deletes a table", async () => {
      const add = (await callTool("add_table", { name: "to_delete" })) as ToolResult;
      expect(add.success).toBe(true);
      const tableId = add.tableId as string;

      const del = (await callTool("delete_table", { tableId })) as ToolResult;
      expect(del.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      const summary = diagram.summary as { tableCount?: number } | undefined;
      expect(summary?.tableCount).toBe(0);
    });

    it("adds a table with a custom color", async () => {
      const add = (await callTool("add_table", {
        name: "colored",
        color: "#abcdef",
      })) as ToolResult;
      expect(add.success).toBe(true);

      const got = (await callTool("get_table", { tableName: "colored" })) as ToolResult;
      expect(got.table?.color).toBe("#abcdef");
    });
  });

  // `update_table` used to be a write that could not fail. The core reducer
  // treated an unknown id as a silent no-op (GUI parity), so the tool answered
  // `Table <id> updated successfully` having changed nothing — the worst possible
  // answer for a caller that types ids by hand and has only the tool's word for
  // what happened. It now rejects the address.
  //
  // A FAILED TOOL CALL IS NOT A THROW here: the MCP layer answers `isError`, and
  // `callTool` surfaces that as `{ success: false, message }` (see
  // helpers/mcp.ts). Assert on both — a spec that only checked `success` would
  // pass just as happily on an unrelated failure — and then read the diagram
  // back, because "reported an error" and "changed nothing" are two claims.
  describe("unknown-id rejection", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("refuses update_table for a bogus tableId", async () => {
      const add = (await callTool("add_table", { name: "keepme" })) as ToolResult;
      expect(add.success).toBe(true);

      const upd = (await callTool("update_table", {
        tableId: "nosuchtable",
        name: "renamed",
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);

      // No partial write: the real table is untouched and still readable.
      const got = (await callTool("get_table", { tableName: "keepme" })) as ToolResult;
      expect(got.success).toBe(true);
      expect(got.table?.name).toBe("keepme");
    });

    it("accepts the same update once the id is the real one", async () => {
      // The refusal is about the ADDRESS, not the payload — same `name`, same
      // diagram, real id.
      const add = (await callTool("add_table", { name: "old_name" })) as ToolResult;
      const tableId = add.tableId as string;
      expect(
        (
          (await callTool("update_table", {
            tableId: "nosuchtable",
            name: "new_name",
          })) as ToolResult
        ).success,
      ).toBe(false);

      const upd = (await callTool("update_table", { tableId, name: "new_name" })) as ToolResult;
      expect(upd.success).toBe(true);
      expect(((await callTool("get_table", { tableId })) as ToolResult).table?.name).toBe(
        "new_name",
      );
    });

    it("refuses update_table for a table that was deleted", async () => {
      // The id was real once. Nothing about the tool's answer may depend on that
      // — a stale id is as unaddressable as a typo'd one.
      const add = (await callTool("add_table", { name: "temporary" })) as ToolResult;
      const tableId = add.tableId as string;
      expect(((await callTool("delete_table", { tableId })) as ToolResult).success).toBe(true);

      const upd = (await callTool("update_table", { tableId, name: "renamed" })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("exports canonical single-table schema as expected SQL", async () => {
      const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = (await callTool("add_table", {
        name: "users",
        fields: [
          { name: "id", type: "SERIAL", primary: true, notNull: true },
          { name: "email", type: "VARCHAR", unique: true, notNull: true },
          { name: "created_at", type: "TIMESTAMP", notNull: true },
        ],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const exported = (await callTool("export_sql", {})) as ToolResult;
      expect(exported.success).toBe(true);
      const sql = (exported.sql ?? exported.data?.sql) as string;
      expect(typeof sql).toBe("string");
      assertMatchesFixture(sql, "tables-canonical.sql");
    });
  });
});
