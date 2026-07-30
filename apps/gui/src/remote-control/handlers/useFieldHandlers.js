import { applyAddField, applyUpdateField, hasField } from "@drawdb-mcp/diagram-core";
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
    // Functional updater for the same reason as addField, and tolerant because
    // `applyUpdateField` REJECTS an unknown table/field pair (the MCP tool must
    // not report success for a typo'd id) while a throw from inside an updater
    // kills the render rather than reaching a caller. `hasField` is the core's
    // own acceptance test, so the skip cannot drift from what core would take.
    //
    // NO PRE-VALIDATION HERE, unlike addField above and updateArea/deleteArea
    // in useAreaHandlers.js — a deliberate divergence, not an omission. A
    // pre-check can only run against `diagram.tables`, the render snapshot,
    // which is one React commit behind the `prev` the updater is given: an
    // `add_field` push followed straight away by `update_field` for that same
    // field can land in ONE React batch, and the check would then false-reject
    // a push the updater is about to apply perfectly well. (useAreaHandlers'
    // addArea comment documents the same batching trap for its index check,
    // which is why THAT validation lives on the provider's counter instead.)
    // Since a rejection here reaches nothing but a warning in the backend log
    // — `DrawDBClientService.push` swallows it, the state is already committed —
    // there is nothing on the other side of that trade to pay for it with.
    diagram.setTables((prev) =>
      hasField({ tables: prev }, params.tableId, params.fieldId)
        ? applyUpdateField({ database: diagram.database, tables: prev }, op, mcpCoreDeps).tables
        : prev,
    );
  });

  useServerHandler("deleteField", (params) => {
    const table = diagram.tables.find((t) => t.id === params.tableId);
    const field = table?.fields.find((f) => f.id === params.fieldId);
    if (!field) throw new Error("Field not found");
    diagram.deleteField(field, params.tableId, params.addToHistory ?? true);
  });
}
