import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";
import { describeDroppedRelationships, describeResolvedAway } from "./import-warnings";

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

      // GUI file format names the area array `subjectAreas`
      // (apps/gui/src/utils/exportSavedData.js renames on export; the GUI
      // import schema requires that key). The internal state uses `areas`.
      // Without this map, a GUI-exported diagram imported here silently
      // dropped every area - the op only reads `areas`. Prefer the internal
      // key when both are present so a mixed payload cannot resurrect a
      // stale alias over the canonical array.
      if (diagram.areas == null && diagram.subjectAreas != null) {
        diagram.areas = diagram.subjectAreas;
      }
      delete diagram.subjectAreas;

      await context.reportProgress({ progress: 30, total: 100 });

      const clearCurrent = input.clearCurrent ?? true;
      // `applyWithMeta`, not `apply`: the op's RESULT is repair meta
      // (`ImportDiagramResult`) naming the relationships normalisation had to
      // discard. `apply` throws that away, and a silent drop of foreign keys is
      // exactly the failure the meta exists to prevent.
      const { result } = await this.diagramState.applyWithMeta({
        type: "importDiagram",
        diagram,
        clearCurrent,
      });
      const state = this.diagramState.getState();

      // Push the RESULTING state, not the caller's payload, and always with
      // `clearCurrent: true`. Two reasons:
      //   - the import op MINTS ids (`ensureEnumIds` / `ensureTypeIds` back-fill
      //     nanoids onto enums/types that arrive without one), so replaying the
      //     input would have the GUI mint DIFFERENT ids for the same entities;
      //   - a MERGE import (`clearCurrent: false`) merges into the BACKEND's
      //     state, which is not necessarily what the GUI is holding. Shipping
      //     the merged result as a replacement is the only push that lands the
      //     GUI on the same document.
      await this.drawdbClient.push("importDiagram", { diagram: state, clearCurrent: true });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("Diagram imported successfully");

      // Counts off the COMMITTED STATE and one warning per divergence — the
      // rule, and why the payload's own counts cannot do this job, is documented
      // once in ./import-warnings.ts.
      const remedy =
        'Import onto a postgresql diagram (or set "database": "postgresql" in the payload) to keep them.';
      const warnings = [
        ...describeDroppedRelationships(result.droppedRelationships),
        ...describeResolvedAway("enum", diagram.enums, state.enums, state.database, remedy),
        ...describeResolvedAway("custom type", diagram.types, state.types, state.database, remedy),
      ];

      return {
        success: true,
        message: "Diagram imported successfully",
        imported: {
          // The EFFECTIVE dialect, which is not always the payload's: a
          // clear-mode import with no `database` key lands on `generic`.
          database: state.database,
          tableCount: state.tables.length,
          relationshipCount: state.relationships.length,
          noteCount: state.notes.length,
          areaCount: state.areas.length,
          enumCount: state.enums.length,
          typeCount: state.types.length,
        },
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    } catch (error) {
      this.logger.error("Failed to import diagram", error);
      throw error;
    }
  }
}
