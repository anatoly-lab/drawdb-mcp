import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { selectTable } from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";
import { nanoid } from "nanoid";

@Injectable()
export class AddTableTool {
  private readonly logger = new Logger(AddTableTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "add_table",
    description:
      "Add a new table to the database diagram. Creates a table with specified fields at given coordinates.",
    parameters: z.object({
      // A new table spawns at the canvas pan, and a backend with no viewport
      // pans to the origin — so (0, 0), not the GUI's current scroll position.
      name: z.string().describe("Table name"),
      x: z.number().optional().describe("X coordinate on canvas (optional, defaults to 0)"),
      y: z.number().optional().describe("Y coordinate on canvas (optional, defaults to 0)"),
      fields: z
        .array(
          z.object({
            name: z.string(),
            type: z.string(),
            size: z
              .union([z.number(), z.string()])
              .optional()
              .describe(
                "Length/size for sized types like VARCHAR or CHAR (e.g. 255). Optional — when omitted, the type's standard default size is applied.",
              ),
            primary: z.boolean().optional().default(false),
            unique: z.boolean().optional().default(false),
            notNull: z.boolean().optional().default(false),
            increment: z.boolean().optional().default(false),
            default: z.string().optional().default(""),
            check: z.string().optional().default(""),
            comment: z.string().optional().default(""),
          }),
        )
        .optional()
        .describe("Array of fields (optional, will create default id field if not provided)"),
      color: z.string().optional().describe("Table color (optional, defaults to #175e7a)"),
      comment: z.string().optional().describe("Table comment (optional)"),
    }),
  })
  async addTable(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      // Step 1: create a DEFAULT table so the core mints the id (and the
      // default `id` field) exactly as the GUI's two-phase add always has.
      // Both steps are ops on the backend's own state now; only the RESULT is
      // pushed.
      const createdTable = await this.diagramState.apply({
        type: "addTable",
        data: null,
        addToHistory: true,
      });

      if (!createdTable || !createdTable.id) {
        throw new Error("Failed to create table: invalid response from frontend");
      }

      await context.reportProgress({ progress: 40, total: 100 });

      // Step 2: Prepare custom fields with generated IDs
      const fields =
        input.fields && input.fields.length > 0
          ? input.fields.map((field: any) => ({
              ...field,
              id: nanoid(),
              default: field.default || "",
              check: field.check || "",
              comment: field.comment || "",
            }))
          : createdTable.fields || []; // Keep default fields if none provided

      // Step 3: Update the table with custom properties
      const updates = {
        name: input.name,
        x: input.x ?? createdTable.x,
        y: input.y ?? createdTable.y,
        fields,
        comment: input.comment || "",
        color: input.color || createdTable.color,
      };

      await this.diagramState.apply({ type: "updateTable", id: createdTable.id, updates });

      // ONE push replaces the old create-then-update round trip: the backend
      // already holds the finished table, so the GUI is handed that exact
      // entity instead of building its own default and being patched. It is
      // read back from COMMITTED state rather than reassembled here, so the two
      // sides store byte-for-byte the same thing.
      const finalTable = selectTable(this.diagramState.getState(), { tableId: createdTable.id });
      await this.drawdbClient.push("addTable", { data: finalTable, addToHistory: true });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Table "${input.name}" added successfully`);

      // Validate all fields have IDs before returning
      const fieldIds = fields
        .filter((f: any) => f && f.id)
        .map((f: any) => ({ name: f.name, id: f.id }));

      if (fieldIds.length !== fields.length) {
        this.logger.warn(
          `Warning: Some fields are missing IDs. Expected ${fields.length}, got ${fieldIds.length}`,
        );
      }

      return {
        success: true,
        message: `Table "${input.name}" added successfully`,
        tableId: createdTable.id,
        fieldIds,
      };
    } catch (error) {
      this.logger.error("Failed to add table", error);
      throw error;
    }
  }
}
