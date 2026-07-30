import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  enumId?: string;
  json?: string;
  summary?: { enumCount?: number; database?: string };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

interface ExportedEnum {
  id: string;
  name: string;
  values: string[];
}

/**
 * The enums the backend actually holds.
 *
 * `get_diagram` reports only an `enumCount`, so it cannot tell "refused the
 * edit" from "applied it to the wrong enum". `export_diagram` serialises the
 * whole authoritative state, which can.
 */
async function readEnums(): Promise<ExportedEnum[]> {
  const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
  expect(exported.success).toBe(true);
  const diagram = JSON.parse(String(exported.json)) as { enums?: ExportedEnum[] };
  return diagram.enums ?? [];
}

describe("Enums", () => {
  it("smoke: tools/list includes expected enum tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_enum", "update_enum", "delete_enum"]));
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
      const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
      expect(setDb.success).toBe(true);
    });

    it("adds an enum with values", async () => {
      const add = (await callTool("add_enum", {
        name: "user_status",
        values: ["pending", "active", "suspended"],
      })) as ToolResult;
      expect(add.success).toBe(true);
      expect(add.enumId !== undefined).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.enumCount).toBe(1);
    });

    it("updates enum values", async () => {
      const add = (await callTool("add_enum", {
        name: "priority",
        values: ["low", "high"],
      })) as ToolResult;
      const enumId = String(add.enumId);

      const upd = (await callTool("update_enum", {
        enumId,
        values: ["low", "medium", "high"],
      })) as ToolResult;
      expect(upd.success).toBe(true);
    });

    it("deletes an enum", async () => {
      const add = (await callTool("add_enum", {
        name: "role",
        values: ["admin", "user"],
      })) as ToolResult;
      const enumId = String(add.enumId);

      const del = (await callTool("delete_enum", { enumId })) as ToolResult;
      expect(del.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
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
    beforeEach(async () => {
      await resetDiagram();
    });

    it("refuses add_enum on a dialect that does not model enums", async () => {
      const setDb = (await callTool("set_database", { database: "mysql" })) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = (await callTool("add_enum", {
        name: "user_role",
        values: ["admin"],
      })) as ToolResult;
      expect(add.success).toBe(false);
      expect(String(add.message)).toMatch(/not supported/i);
      expect(String(add.message)).toMatch(/mysql/);

      // Nothing was committed, and the diagram is still readable.
      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.success).toBe(true);
      expect(diagram.summary?.enumCount).toBe(0);
    });

    it("accepts the same add_enum once the dialect supports it", async () => {
      // The refusal is about the DIALECT, not the payload — same arguments, same
      // diagram, different `database`.
      await callTool("set_database", { database: "mysql" });
      expect(
        ((await callTool("add_enum", { name: "user_role", values: ["admin"] })) as ToolResult)
          .success,
      ).toBe(false);

      const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
      expect(setDb.success).toBe(true);

      const add = (await callTool("add_enum", {
        name: "user_role",
        values: ["admin"],
      })) as ToolResult;
      expect(add.success).toBe(true);
      expect(((await callTool("get_diagram", {})) as ToolResult).summary?.enumCount).toBe(1);
    });

    it("refuses a dialect switch that would orphan existing enums", async () => {
      await callTool("set_database", { database: "postgresql" });
      expect(
        ((await callTool("add_enum", { name: "user_role", values: ["admin"] })) as ToolResult)
          .success,
      ).toBe(true);

      const setDb = (await callTool("set_database", { database: "mysql" })) as ToolResult;
      expect(setDb.success).toBe(false);
      expect(String(setDb.message)).toMatch(/does not support enums/i);

      // The refusal left BOTH halves alone — this is the case where a stripping
      // implementation would have deleted the user's enums as a side effect of a
      // metadata edit.
      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.database).toBe("postgresql");
      expect(diagram.summary?.enumCount).toBe(1);
    });

    it("drops enums an imported diagram's dialect cannot hold", async () => {
      // An IMPORT resolves instead of refusing: a whole document is arriving,
      // usually from somewhere that never had a dialect to agree with, and
      // throwing away its tables over a collection the target cannot render
      // would make the import useless. The enums simply do not survive.
      const imp = (await callTool("import_diagram", {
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
      })) as ToolResult;
      expect(imp.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.database).toBe("mysql");
      expect(diagram.summary?.enumCount).toBe(0);
    });
  });

  // `update_enum` used to be a write that could not fail: the core reducer
  // treated an unknown id as a silent no-op (GUI parity), so the tool answered
  // `Enum <id> updated successfully` having changed nothing. Enum ids are nanoid
  // STRINGS — a numeric-looking id is an unknown id, never an array index.
  //
  // See specs/tables.e2e-spec.ts for why `{ success: false, message }` and not a
  // throw is what a refusal looks like from here.
  describe("unknown-id rejection", () => {
    beforeEach(async () => {
      await resetDiagram();
      await callTool("set_database", { database: "postgresql" });
    });

    it("refuses update_enum for a bogus enumId", async () => {
      const add = (await callTool("add_enum", { name: "priority", values: ["low"] })) as ToolResult;
      expect(add.success).toBe(true);

      const upd = (await callTool("update_enum", {
        enumId: "nosuchenum",
        values: ["low", "high"],
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);

      // No partial write — the real enum kept its name AND its values.
      expect(await readEnums()).toEqual([
        { id: String(add.enumId), name: "priority", values: ["low"] },
      ]);
    });

    it("refuses a numeric-looking enumId: enum ids are strings, not indices", async () => {
      // "0" would address the first enum under the areas/notes index model. It
      // must not here — the tool that answers success for "0" is the tool that
      // silently edits the wrong enum next time the order changes.
      const add = (await callTool("add_enum", { name: "priority", values: ["low"] })) as ToolResult;
      expect(add.success).toBe(true);

      const upd = (await callTool("update_enum", { enumId: "0", name: "byIndex" })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);
      expect((await readEnums()).map((e) => e.name)).toEqual(["priority"]);
    });

    it("accepts the same update once the id is the real one", async () => {
      // The refusal is about the ADDRESS, not the payload.
      const add = (await callTool("add_enum", { name: "priority", values: ["low"] })) as ToolResult;
      const enumId = String(add.enumId);
      expect(
        (
          (await callTool("update_enum", {
            enumId: "nosuchenum",
            values: ["low", "high"],
          })) as ToolResult
        ).success,
      ).toBe(false);

      const upd = (await callTool("update_enum", {
        enumId,
        values: ["low", "high"],
      })) as ToolResult;
      expect(upd.success).toBe(true);
      expect((await readEnums())[0]?.values).toEqual(["low", "high"]);
    });

    it("refuses update_enum for an enum that was deleted", async () => {
      const add = (await callTool("add_enum", { name: "role", values: ["admin"] })) as ToolResult;
      const enumId = String(add.enumId);
      expect(((await callTool("delete_enum", { enumId })) as ToolResult).success).toBe(true);

      const upd = (await callTool("update_enum", { enumId, name: "renamed" })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);
      expect(await readEnums()).toEqual([]);
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
      await callTool("set_database", { database: "postgresql" });
    });

    it("exports an enum as expected SQL", async () => {
      const add = (await callTool("add_enum", {
        name: "order_status",
        values: ["placed", "paid", "shipped", "delivered", "cancelled"],
      })) as ToolResult;
      expect(add.success).toBe(true);

      const exported = (await callTool("export_sql", {})) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "enums-canonical.sql");
    });
  });
});
