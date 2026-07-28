import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { selectTable } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class GetTableTool {
  private readonly logger = new Logger(GetTableTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "get_table",
    description:
      "Get detailed information about a specific table by ID or name. Returns table structure, fields, indices, and metadata.",
    parameters: z.object({
      tableId: z.string().optional().describe("Table ID to look up"),
      tableName: z.string().optional().describe("Table name to look up"),
    }),
  })
  async getTable(input: any, context: Context) {
    try {
      if (!input.tableId && !input.tableName) {
        throw new Error("Either tableId or tableName must be provided");
      }

      await context.reportProgress({ progress: 25, total: 100 });

      // A pure read: `getState()` is synchronous and bypasses the writer queue
      // by design (see DiagramStateService), and `selectTable` is the same
      // lookup-by-id-then-name selector the GUI handler used — including the
      // "Table not found: <id|name>" message, so the error surface is
      // unchanged.
      const table = selectTable(this.diagramState.getState(), {
        tableId: input.tableId,
        tableName: input.tableName,
      });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Retrieved table: ${table.name}`);

      return {
        success: true,
        table,
        summary: {
          name: table.name,
          fieldCount: table.fields?.length || 0,
          indexCount: table.indices?.length || 0,
          color: table.color,
          position: { x: table.x, y: table.y },
        },
      };
    } catch (error) {
      this.logger.error("Failed to get table", error);
      throw error;
    }
  }
}
