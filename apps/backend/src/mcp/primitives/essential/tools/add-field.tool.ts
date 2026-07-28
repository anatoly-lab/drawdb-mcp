import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { selectTable } from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";
import { nanoid } from "nanoid";

@Injectable()
export class AddFieldTool {
  private readonly logger = new Logger(AddFieldTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "add_field",
    description:
      "Add a new field to an existing table in the diagram. Use this to add columns after table creation.",
    parameters: z.object({
      tableId: z.string().describe("ID of the table to add the field to"),
      name: z.string().describe("Field name"),
      type: z.string().describe("Field data type (e.g., INTEGER, VARCHAR, TEXT)"),
      size: z
        .union([z.number(), z.string()])
        .optional()
        .describe(
          "Length/size for sized types like VARCHAR or CHAR (e.g. 255). Optional — when omitted, the type's standard default size is applied.",
        ),
      primary: z.boolean().optional().default(false).describe("Is primary key"),
      unique: z.boolean().optional().default(false).describe("Has unique constraint"),
      notNull: z.boolean().optional().default(false).describe("Has NOT NULL constraint"),
      increment: z.boolean().optional().default(false).describe("Auto-increment"),
      default: z.string().optional().default("").describe("Default value"),
      check: z.string().optional().default("").describe("Check constraint"),
      comment: z.string().optional().default("").describe("Field comment"),
    }),
  })
  async addField(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      const fieldId = nanoid();
      const fieldData = {
        id: fieldId,
        name: input.name,
        type: input.type,
        ...(input.size !== undefined && { size: input.size }),
        primary: input.primary || false,
        unique: input.unique || false,
        notNull: input.notNull || false,
        increment: input.increment || false,
        default: input.default || "",
        check: input.check || "",
        comment: input.comment || "",
      };

      await context.reportProgress({ progress: 50, total: 100 });

      await this.diagramState.apply({
        type: "addField",
        tableId: input.tableId,
        field: fieldData,
      });

      // Push the MATERIALIZED field, read back from committed state: the
      // backend's core deps include `withTypeDefaults`, so the stored field may
      // carry a `size` the payload above did not. Pushing the stored one keeps
      // both sides byte-identical instead of relying on the GUI to re-derive
      // the same default.
      const storedTable = selectTable(this.diagramState.getState(), { tableId: input.tableId });
      const storedField = storedTable.fields.find((f: any) => f.id === fieldId) ?? fieldData;
      await this.drawdbClient.push("addField", { tableId: input.tableId, field: storedField });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Field "${input.name}" added to table ${input.tableId}`);

      return {
        success: true,
        message: `Field "${input.name}" added to table ${input.tableId}`,
        fieldId,
        tableId: input.tableId,
      };
    } catch (error) {
      this.logger.error("Failed to add field", error);
      throw error;
    }
  }
}
