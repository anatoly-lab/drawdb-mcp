import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { fromDBML } from "@drawdb-mcp/diagram-core";
import type { DrawDBDiagramImport } from "@drawdb-mcp/diagram-core";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";
import { describeDroppedRelationships, describeResolvedAway } from "./import-warnings";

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
      // `warnings` is DESTRUCTURED OFF, not spread into the op: it is the parse's
      // report on itself (the refs `fromDBML` could not store), not diagram data,
      // and `diagramImportSchema` is a `looseObject` that would carry it into the
      // payload unremarked.
      const { warnings: parseWarnings, ...parsedRest } = parsed;
      // `ParsedDbmlDiagram`'s entities are precise interfaces; the op's
      // `diagramImportSchema` types them as index-signature'd loose objects.
      // The two describe the same JSON, so the cast is a shape-erasure, and the
      // op is validated by zod at `apply()` anyway.
      const parsedDiagram = parsedRest as unknown as DrawDBDiagramImport;

      // KEEP THE CURRENT DIALECT. DBML does not name one — `ParsedDbmlDiagram`
      // has no `database` key at all — and a clear-mode `importDiagram` with no
      // `database` falls back to `DB.GENERIC`. That default is wrong for this
      // tool in two compounding ways:
      //   - it silently RE-DIALECTS the diagram: importing DBML onto somebody's
      //     PostgreSQL document used to leave it `generic`, so every subsequent
      //     datatype lookup and `export_sql` answered for the wrong database;
      //   - `generic` has no enums (`dbCapabilities` in diagram-core, transcribed
      //     from the GUI's `databases` table), and the import op now RESOLVES
      //     each collection against the target dialect — so DBML `enum` blocks
      //     were dropped outright on a fresh diagram, which is the one thing a
      //     DBML import is most likely to carry beyond tables.
      // Carrying the state's own dialect over fixes both: an enum-bearing DBML
      // imported onto a PostgreSQL diagram keeps its enums, and no import ever
      // changes the dialect behind the caller's back. `?? ` (not an
      // unconditional overwrite) so a future DBML importer that DOES state a
      // database still wins.
      const diagram: DrawDBDiagramImport = {
        ...parsedDiagram,
        database: parsedDiagram.database ?? this.diagramState.getState().database,
      };

      // `applyWithMeta`: the op's result names the relationships normalisation
      // had to discard. A DBML file's refs always point at tables the same file
      // defines, so this should stay empty — which is exactly why it is worth
      // reporting rather than assuming.
      const { result } = await this.diagramState.applyWithMeta({
        type: "importDiagram",
        diagram,
        clearCurrent,
      });
      const state = this.diagramState.getState();

      // Same rule as import_diagram: push the RESULTING state as a replacement,
      // because the import minted the enum/type ids the two sides must share.
      await this.drawdbClient.push("importDiagram", { diagram: state, clearCurrent: true });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log("DBML imported successfully");

      // Counts off the COMMITTED STATE and one warning per divergence — the
      // rule, and why the file's own counts cannot do this job, is documented
      // once in ./import-warnings.ts. The enum case is the one that bites here:
      // drawdb models enums as first-class PostgreSQL objects, so a DBML file
      // with `enum` blocks imported onto a MySQL (or `generic`) diagram keeps its
      // tables and loses its enums. Silently switching somebody's dialect would
      // be a worse surprise than the drop, so the remedy is stated instead.
      //
      // THE PARSE'S OWN WARNINGS COME FIRST, because they name losses that
      // happened BEFORE the payload existed — a `<>` ref, a composite foreign key
      // or an unresolvable endpoint that `fromDBML` skipped — and are therefore
      // invisible to everything downstream, `droppedRelationships` included.
      const warnings = [
        ...parseWarnings,
        ...describeDroppedRelationships(result.droppedRelationships),
        ...describeResolvedAway(
          "enum",
          parsed.enums,
          state.enums,
          state.database,
          "Switch the diagram to postgresql (set_database) and import again to keep them.",
        ),
      ];

      return {
        success: true,
        message: "DBML imported successfully",
        imported: {
          tableCount: state.tables.length,
          relationshipCount: state.relationships.length,
          enumCount: state.enums.length,
        },
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    } catch (error) {
      this.logger.error("Failed to import DBML", error);
      throw error;
    }
  }
}
