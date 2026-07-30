import { callTool, listTools } from "../helpers/mcp";
import { resetDiagram } from "../helpers/reset";
import { assertMatchesFixture } from "../helpers/fixtures";

interface ToolResult {
  success?: boolean;
  message?: string;
  tableId?: string;
  fieldId?: string;
  fieldIds?: { name: string; id: string }[];
  relationshipId?: string;
  json?: string;
  summary?: { relationshipCount?: number };
  sql?: string;
  data?: { sql?: string };
  [k: string]: unknown;
}

interface ExportedRelationship {
  id: string;
  name: string;
  cardinality: string;
}

/**
 * The relationships the backend actually holds.
 *
 * `get_diagram` reports only a `relationshipCount`, so it cannot tell "refused
 * the edit" from "applied it to the wrong relationship" — or from a PARTIAL
 * write that left the count alone. `export_diagram` serialises the whole
 * authoritative state, which can.
 */
async function readRelationships(): Promise<ExportedRelationship[]> {
  const exported = (await callTool("export_diagram", { formatted: false })) as ToolResult;
  expect(exported.success).toBe(true);
  const diagram = JSON.parse(String(exported.json)) as { relationships?: ExportedRelationship[] };
  return diagram.relationships ?? [];
}

async function setupTwoTables(): Promise<{
  ordersTableId: string;
  ordersIdFieldId: string;
  itemsTableId: string;
  itemsOrderIdFieldId: string;
}> {
  const orders = (await callTool("add_table", {
    name: "orders",
    fields: [{ name: "id", type: "INTEGER", primary: true, notNull: true }],
  })) as ToolResult;
  const items = (await callTool("add_table", {
    name: "items",
    fields: [
      { name: "id", type: "INTEGER", primary: true, notNull: true },
      { name: "order_id", type: "INTEGER", notNull: true },
    ],
  })) as ToolResult;
  const itemsFieldIds = items.fieldIds ?? [];
  const orderIdField = itemsFieldIds.find((f) => f.name === "order_id");
  expect(orderIdField).toBeDefined();
  const ordersIdField = (orders.fieldIds ?? []).find((f) => f.name === "id");
  expect(ordersIdField).toBeDefined();
  return {
    ordersTableId: orders.tableId as string,
    ordersIdFieldId: ordersIdField!.id,
    itemsTableId: items.tableId as string,
    itemsOrderIdFieldId: orderIdField!.id,
  };
}

describe("Relationships", () => {
  it("smoke: tools/list includes expected relationship tools", async () => {
    const tools = await listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["add_relationship", "update_relationship", "delete_relationship"]),
    );
  });

  describe("behavioral", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("adds a relationship between two tables", async () => {
      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk_items_order",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
        cardinality: "many_to_one",
      })) as ToolResult;
      expect(rel.success).toBe(true);
      expect(typeof rel.relationshipId).toBe("string");

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.relationshipCount).toBe(1);
    });

    it("updates a relationship cardinality", async () => {
      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk1",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
        cardinality: "many_to_one",
      })) as ToolResult;
      const relationshipId = rel.relationshipId as string;

      const upd = (await callTool("update_relationship", {
        relationshipId,
        cardinality: "one_to_one",
      })) as ToolResult;
      expect(upd.success).toBe(true);
    });

    it("deletes a relationship", async () => {
      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk1",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
      })) as ToolResult;
      const relationshipId = rel.relationshipId as string;

      const del = (await callTool("delete_relationship", { relationshipId })) as ToolResult;
      expect(del.success).toBe(true);

      const diagram = (await callTool("get_diagram", {})) as ToolResult;
      expect(diagram.summary?.relationshipCount).toBe(0);
    });
  });

  // `update_relationship` used to be a write that could not fail: the core
  // reducer treated an unknown id as a silent no-op (GUI parity), so the tool
  // answered `Relationship <id> updated successfully` having changed nothing. See
  // specs/tables.e2e-spec.ts for why `{ success: false, message }` and not a
  // throw is what a refusal looks like from here.
  describe("unknown-id rejection", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("refuses update_relationship for a bogus relationshipId", async () => {
      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk1",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
        cardinality: "many_to_one",
      })) as ToolResult;
      expect(rel.success).toBe(true);

      const upd = (await callTool("update_relationship", {
        relationshipId: "nosuchrelationship",
        cardinality: "one_to_one",
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);

      // No partial write: the real relationship is still there, and still
      // `many_to_one`. The refused update asked for `one_to_one`, so the count
      // alone would have passed on a write that landed anyway.
      const rels = await readRelationships();
      expect(rels).toHaveLength(1);
      expect(rels[0]?.id).toBe(String(rel.relationshipId));
      expect(rels[0]?.name).toBe("fk1");
      expect(rels[0]?.cardinality).toBe("many_to_one");
    });

    it("accepts the same update once the id is the real one", async () => {
      // The refusal is about the ADDRESS, not the payload.
      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk1",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
        cardinality: "many_to_one",
      })) as ToolResult;
      const relationshipId = rel.relationshipId as string;
      expect(
        (
          (await callTool("update_relationship", {
            relationshipId: "nosuchrelationship",
            cardinality: "one_to_one",
          })) as ToolResult
        ).success,
      ).toBe(false);

      expect(
        (
          (await callTool("update_relationship", {
            relationshipId,
            cardinality: "one_to_one",
          })) as ToolResult
        ).success,
      ).toBe(true);
      expect((await readRelationships())[0]?.cardinality).toBe("one_to_one");
    });

    it("refuses update_relationship for one the delete_table cascade removed", async () => {
      // The relationship id was real, and nothing addressed it directly to make
      // it go: deleting a table drops every relationship touching it. A stale id
      // must not read as a successful edit afterwards.
      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk1",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
      })) as ToolResult;
      const relationshipId = rel.relationshipId as string;

      expect(
        ((await callTool("delete_table", { tableId: ids.ordersTableId })) as ToolResult).success,
      ).toBe(true);
      expect(((await callTool("get_diagram", {})) as ToolResult).summary?.relationshipCount).toBe(
        0,
      );

      const upd = (await callTool("update_relationship", {
        relationshipId,
        cardinality: "one_to_one",
      })) as ToolResult;
      expect(upd.success).toBe(false);
      expect(String(upd.message)).toMatch(/not found/i);
    });
  });

  describe("golden-file", () => {
    beforeEach(async () => {
      await resetDiagram();
    });

    it("exports two related tables as expected SQL", async () => {
      const setDb = (await callTool("set_database", { database: "postgresql" })) as ToolResult;
      expect(setDb.success).toBe(true);

      const ids = await setupTwoTables();
      const rel = (await callTool("add_relationship", {
        name: "fk_items_order",
        startTableId: ids.itemsTableId,
        startFieldId: ids.itemsOrderIdFieldId,
        endTableId: ids.ordersTableId,
        endFieldId: ids.ordersIdFieldId,
        cardinality: "many_to_one",
      })) as ToolResult;
      expect(rel.success).toBe(true);

      const exported = (await callTool("export_sql", {})) as ToolResult;
      const sql = (exported.sql ?? exported.data?.sql) as string;
      assertMatchesFixture(sql, "relationships-canonical.sql");
    });
  });
});
