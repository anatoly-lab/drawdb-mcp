import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { asCodecDiagram, toDBML } from "@drawdb-mcp/diagram-core";
import type { CodecDiagram, HasEnums, HasRelationships } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ExportDBMLTool {
  private readonly logger = new Logger(ExportDBMLTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "export_dbml",
    description:
      "Export the diagram as DBML (Database Markup Language). DBML is a simple, readable format for defining database schemas that can be used for documentation and version control. The format is database-agnostic and human-readable.",
    parameters: z.object({}),
  })
  async exportDBML(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      // NO `translate` option. The GUI passed `i18n.t` so `cardinality()` could
      // also recognise a TRANSLATED cardinality string — a defence for legacy
      // diagrams only; live diagrams store the raw `Cardinality` values, which
      // match without a translator. There is no i18n in a headless backend, and
      // inventing one would be worse than matching the raw values.
      //
      // The cast narrows `CodecDiagram`'s optional `enums`/`relationships` to
      // required, which `toDBML` dereferences unguarded. It is sound BY TYPE
      // here, not by hope: `DiagramState` has all seven keys non-optional.
      // `CodecDiagram` only makes them optional because its other two callers
      // (the GUI export menu, the DBML side panel) send different subsets.
      const diagram = asCodecDiagram(this.diagramState.getState()) as CodecDiagram &
        HasEnums &
        HasRelationships;
      const dbml = toDBML(diagram);

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("Exported DBML successfully");

      return {
        success: true,
        message: "DBML exported successfully",
        dbml,
      };
    } catch (error) {
      this.logger.error("Failed to export DBML", error);
      throw error;
    }
  }
}
