import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ExportDiagramTool {
  private readonly logger = new Logger(ExportDiagramTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "export_diagram",
    description:
      "Export the complete diagram as JSON. Returns the full diagram structure that can be saved and later imported. Useful for persisting AI-created diagrams.",
    parameters: z.object({
      formatted: z
        .boolean()
        .optional()
        .default(false)
        .describe("Pretty-print JSON with indentation (default: false for compact)"),
    }),
  })
  async exportDiagram(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      // `JSON.stringify` of the state plus a trailing `subjectAreas` alias,
      // which is why the export -> import -> export round trip is byte-stable:
      // every state the core produces starts life as `createEmptyState()`'s
      // seven keys and is only ever rebuilt with `{ ...state, ... }`, so the
      // key ORDER never moves; `importDiagram` normalizes `subjectAreas` away
      // before storing, so the alias is re-appended identically on every
      // export. The e2e diagram spec asserts this.
      //
      // `subjectAreas` is the GUI FILE-format name for the same array
      // (`apps/gui/src/utils/exportSavedData.js` renames on export; the GUI
      // import schema REQUIRES it). Emitting both keys keeps MCP exports
      // importable in the GUI while the internal state stays `areas`.
      const diagram = this.diagramState.getState();
      const exportPayload = { ...diagram, subjectAreas: diagram.areas };

      await context.reportProgress({ progress: 75, total: 100 });

      // Format JSON based on user preference
      const json = input.formatted
        ? JSON.stringify(exportPayload, null, 2)
        : JSON.stringify(exportPayload);

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("Diagram exported successfully");

      return {
        success: true,
        message: "Diagram exported successfully",
        json,
        // One count per collection the `json` above carries, so the summary can
        // be trusted as a table of contents for it. `enums`/`types` were the two
        // that were missing, which made an export look empty of the PostgreSQL
        // entities it was in fact carrying. Same key names as `get_diagram`'s
        // summary.
        summary: {
          database: diagram.database,
          tableCount: diagram.tables?.length || 0,
          relationshipCount: diagram.relationships?.length || 0,
          noteCount: diagram.notes?.length || 0,
          areaCount: diagram.areas?.length || 0,
          enumCount: diagram.enums?.length || 0,
          typeCount: diagram.types?.length || 0,
        },
      };
    } catch (error) {
      this.logger.error("Failed to export diagram", error);
      throw error;
    }
  }
}
