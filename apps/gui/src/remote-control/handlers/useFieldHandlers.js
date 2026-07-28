import { applyAddField, applyUpdateField } from "@drawdb-mcp/diagram-core";
import { useDiagram } from "../../hooks";
import { mcpCoreDeps } from "../../utils/diagramCore";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for field commands:
 * addField / updateField / deleteField.
 *
 * addField/updateField delegate straight to diagram-core with `mcpCoreDeps`,
 * which injects `withTypeDefaults` (utils/diagramCore.js) as the core's
 * `applyFieldTypeDefaults` dependency - that is the dbToTypes-driven `size`
 * backfill MCP-created and MCP-retyped fields need. The core's own default is
 * the identity function, so dropping the injection would silently disable it.
 *
 * deleteField still goes through DiagramContext: the removal + relationship
 * cascade is a core op (the context delegates it), but the undo entry it
 * builds is GUI-owned.
 */
export default function useFieldHandlers() {
  const diagram = useDiagram();

  useServerHandler("addField", (params) => {
    const op = { type: "addField", tableId: params.tableId, field: params.field };
    // Validate against the render-time snapshot so a missing table surfaces
    // as `Table <id> not found` to the MCP caller instead of throwing inside
    // a state updater. (Result discarded.)
    applyAddField({ database: diagram.database, tables: diagram.tables }, op, mcpCoreDeps);
    // Commit through a functional updater: replacing the whole array from the
    // closure snapshot would revert any concurrent edit to another table, and
    // nothing serialises MCP tool calls today. The recomputation is
    // deterministic - the field arrives fully formed (id included) from the
    // backend, and `withTypeDefaults` is pure - so a repeated updater call
    // (StrictMode) is idempotent.
    diagram.setTables((prev) => {
      const target = prev.find((t) => t.id === params.tableId);
      // Tolerant on BOTH counts, because neither may throw from inside an
      // updater (a throw here kills the render instead of reaching the MCP
      // caller):
      //   - the table may have been removed between validation and commit;
      //   - the field id may ALREADY be present, which `applyAddField`'s
      //     duplicate-id guard rejects. React is free to re-invoke an updater
      //     (StrictMode does), and the second pass would see its own append,
      //     so skipping is both the idempotent and the safe answer.
      if (!target || target.fields.some((f) => f.id === params.field.id)) return prev;
      return applyAddField({ database: diagram.database, tables: prev }, op, mcpCoreDeps).tables;
    });
  });

  useServerHandler("updateField", (params) => {
    const op = {
      type: "updateField",
      tableId: params.tableId,
      fieldId: params.fieldId,
      updates: params.updates,
    };
    // Functional updater for the same reason as addField; `applyUpdateField`
    // never throws (unknown ids are a silent no-op), so no guard is needed.
    diagram.setTables(
      (prev) =>
        applyUpdateField({ database: diagram.database, tables: prev }, op, mcpCoreDeps).tables,
    );
  });

  useServerHandler("deleteField", (params) => {
    const table = diagram.tables.find((t) => t.id === params.tableId);
    const field = table?.fields.find((f) => f.id === params.fieldId);
    if (!field) throw new Error("Field not found");
    diagram.deleteField(field, params.tableId, params.addToHistory ?? true);
  });
}
