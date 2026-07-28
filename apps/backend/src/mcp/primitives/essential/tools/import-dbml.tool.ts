import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { fromDBML } from "@drawdb-mcp/diagram-core";
import type { DrawDBDiagramImport } from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ImportDBMLTool {
  private readonly logger = new Logger(ImportDBMLTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "import_dbml",
    description:
      "Import a database schema from DBML (Database Markup Language) format. DBML is a simple, readable DSL for defining database schemas. This will parse the DBML and create tables, relationships, and enums in the diagram. Replaces the current diagram by default.",
    parameters: z.object({
      dbml: z.string().describe("DBML string containing the database schema definition"),
      clearCurrent: z
        .boolean()
        .optional()
        .default(true)
        .describe("Clear current diagram before importing (default: true)"),
    }),
  })
  async importDBML(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      // Validate DBML is not empty
      if (!input.dbml || typeof input.dbml !== "string" || !input.dbml.trim()) {
        throw new Error("DBML content is required and must be a non-empty string");
      }

      await context.reportProgress({ progress: 30, total: 100 });

      // The parse is wrapped so a syntax error keeps the message shape the GUI
      // handler produced ("DBML import failed: <parser message>"); the store
      // step below is a plain `importDiagram` op, whose own errors are the
      // core's and are already legible.
      let parsed;
      try {
        parsed = fromDBML(input.dbml);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`DBML import failed: ${message}`, { cause: error });
      }

      const clearCurrent = input.clearCurrent ?? true;
      // `ParsedDbmlDiagram`'s entities are precise interfaces; the op's
      // `diagramImportSchema` types them as index-signature'd loose objects.
      // The two describe the same JSON, so the cast is a shape-erasure, and the
      // op is validated by zod at `apply()` anyway.
      await this.diagramState.apply({
        type: "importDiagram",
        diagram: parsed as unknown as DrawDBDiagramImport,
        clearCurrent,
      });

      // Same rule as import_diagram: push the RESULTING state as a replacement,
      // because the import minted the enum/type ids the two sides must share.
      await this.drawdbClient.push("importDiagram", {
        diagram: this.diagramState.getState(),
        clearCurrent: true,
      });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("DBML imported successfully");

      return {
        success: true,
        message: "DBML imported successfully",
        imported: {
          tableCount: parsed.tables?.length || 0,
          relationshipCount: parsed.relationships?.length || 0,
          enumCount: parsed.enums?.length || 0,
        },
      };
    } catch (error) {
      this.logger.error("Failed to import DBML", error);
      throw error;
    }
  }
}
