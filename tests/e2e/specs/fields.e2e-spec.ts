import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  tableId?: string;
  fieldId?: string;
  fieldIds?: { name: string; id: string }[];
  table?: { fields?: { id: string; name: string; type: string }[] };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

async function addTableWithIdField(): Promise<{ tableId: string; idFieldId: string }> {
  const add = (await callTool("add_table", {
    name: "items",
    fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
  })) as ToolResult;
  expect(add.success).toBe(true);
  const tableId = add.tableId as string;
  const fieldIds = add.fieldIds ?? [];
  expect(fieldIds.length).toBe(1);
  return { tableId, idFieldId: fieldIds[0].id };
}

describe("Fields", () => {
  it("smoke: tools/list includes expected field tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_field", "update_field", "delete_field"]));
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("adds a field to an existing table", async () => {
      const { tableId } = await addTableWithIdField();

      const add = (await callTool("add_field", {
        tableId,
        name: "description",
        type: "TEXT",
      })) as ToolResult;
      expect(add.success).toBe(true);
      expect(typeof add.fieldId).toBe("string");

      const got = (await callTool("get_table", { tableId })) as ToolResult;
      const names = (got.table?.fields ?? []).map((f) => f.name);
      expect(names).toContain("description");
    });

    it("updates a field type", async () => {
      const { tableId } = await addTableWithIdField();
      const add = (await callTool("add_field", {
        tableId,
        name: "amount",
        type: "INTEGER",
      })) as ToolResult;
      const fieldId = add.fieldId as string;

      const upd = (await callTool("update_field", {
        tableId,
        fieldId,
        type: "BIGINT",
      })) as ToolResult;
      expect(upd.success).toBe(true);

      const got = (await callTool("get_table", { tableId })) as ToolResult;
      const updated = (got.table?.fields ?? []).find((f) => f.id === fieldId);
      expect(updated?.type).toBe("BIGINT");
    });

    it("deletes a field", async () => {
      const { tableId } = await addTableWithIdField();
      const add = (await callTool("add_field", {
        tableId,
        name: "temporary",
        type: "TEXT",
      })) as ToolResult;
      const fieldId = add.fieldId as string;

      const del = (await callTool("delete_field", { tableId, fieldId })) as ToolResult;
      expect(del.success).toBe(true);

      const got = (await callTool("get_table", { tableId })) as ToolResult;
      const names = (got.table?.fields ?? []).map((f) => f.name);
      expect(names).not.toContain("temporary");
    });
  });

  // `update_field` used to be the one write that could not fail. The core
  // reducer treated an unknown table or field id as a silent no-op (GUI parity),
  // so the tool answered `Field <id> updated successfully` having changed
  // nothing — the worst possible answer for a caller that types ids by hand and
  // has only the tool's word for what happened. It now rejects the address.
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

    it("refuses update_field for a bogus fieldId on a real table", async () => {
      const { tableId, idFieldId } = await addTableWithIdField();

      const upd = (await callTool("update_field", {
        tableId,
        fieldId: "nosuchfield",
        name: "renamed",
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);

      // The table is untouched — no partial write, and still readable.
      const got = (await callTool("get_table", { tableId })) as ToolResult;
      expect(got.success).toBe(true);
      const fields = got.table?.fields ?? [];
      expect(fields.map((f) => f.id)).toEqual([idFieldId]);
      expect(fields.map((f) => f.name)).toEqual(["id"]);
    });

    it("refuses update_field for a bogus tableId", async () => {
      const { tableId, idFieldId } = await addTableWithIdField();

      const upd = (await callTool("update_field", {
        tableId: "nosuchtable",
        fieldId: idFieldId,
        name: "renamed",
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);

      // A real field id on the wrong table must not be found by a global scan.
      const got = (await callTool("get_table", { tableId })) as ToolResult;
      expect((got.table?.fields ?? []).map((f) => f.name)).toEqual(["id"]);
    });

    it("accepts the same update once the ids are the real ones", async () => {
      // The refusal is about the ADDRESS, not the payload — same `name`, same
      // diagram, real ids.
      const { tableId, idFieldId } = await addTableWithIdField();
      expect(
        (
          (await callTool("update_field", {
            tableId,
            fieldId: "nosuchfield",
            name: "renamed",
          })) as ToolResult
        ).success,
      ).toBe(false);

      const upd = (await callTool("update_field", {
        tableId,
        fieldId: idFieldId,
        name: "renamed",
      })) as ToolResult;
      expect(upd.success).toBe(true);

      const got = (await callTool("get_table", { tableId })) as ToolResult;
      expect((got.table?.fields ?? []).map((f) => f.name)).toEqual(["renamed"]);
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("exports a 4-field table as expected SQL", async () => {
      const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = (await callTool("add_table", {
        name: "products",
        fields: [
          { name: "id", type: "SERIAL", primary: true, notNull: true },
          { name: "name", type: "VARCHAR", notNull: true },
          { name: "price", type: "NUMERIC", notNull: true },
          { name: "active", type: "BOOLEAN", notNull: true, default: "true" },
        ],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const exported = (await callTool("export_sql", {})) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "fields-canonical.sql");
    });
  });
});
