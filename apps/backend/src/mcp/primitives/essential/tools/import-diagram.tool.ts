import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ImportDiagramTool {
  private readonly logger = new Logger(ImportDiagramTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "import_diagram",
    description:
      "Import a complete diagram from JSON. Replaces the current diagram with the provided one. Use this to load previously exported diagrams.",
    parameters: z.object({
      json: z.string().describe("JSON string containing the complete diagram structure"),
      clearCurrent: z
        .boolean()
        .optional()
        .default(true)
        .describe("Clear current diagram before importing (default: true)"),
    }),
  })
  async importDiagram(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      // Parse and validate JSON
      let diagram;
      try {
        diagram = JSON.parse(input.json);
      } catch (parseError) {
        const errorMsg = parseError instanceof Error ? parseError.message : "Unknown parsing error";
        throw new Error(`Invalid JSON: ${errorMsg}`, { cause: parseError });
      }

      // Validate required structure
      if (!diagram || typeof diagram !== "object") {
        throw new Error("Diagram must be a valid JSON object");
      }

      await context.reportProgress({ progress: 30, total: 100 });

      const clearCurrent = input.clearCurrent ?? true;
      await this.diagramState.apply({ type: "importDiagram", diagram, clearCurrent });

      // Push the RESULTING state, not the caller's payload, and always with
      // `clearCurrent: true`. Two reasons:
      //   - the import op MINTS ids (`ensureEnumIds` / `ensureTypeIds` back-fill
      //     nanoids onto enums/types that arrive without one), so replaying the
      //     input would have the GUI mint DIFFERENT ids for the same entities;
      //   - a MERGE import (`clearCurrent: false`) merges into the BACKEND's
      //     state, which is not necessarily what the GUI is holding. Shipping
      //     the merged result as a replacement is the only push that lands the
      //     GUI on the same document.
      await this.drawdbClient.push("importDiagram", {
        diagram: this.diagramState.getState(),
        clearCurrent: true,
      });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("Diagram imported successfully");

      return {
        success: true,
        message: "Diagram imported successfully",
        imported: {
          database: diagram.database,
          tableCount: diagram.tables?.length || 0,
          relationshipCount: diagram.relationships?.length || 0,
          noteCount: diagram.notes?.length || 0,
          areaCount: diagram.areas?.length || 0,
        },
      };
    } catch (error) {
      this.logger.error("Failed to import diagram", error);
      throw error;
    }
  }
}
