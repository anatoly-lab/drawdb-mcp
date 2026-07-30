import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { asCodecDiagram, exportSQL } from "@drawdb-mcp/diagram-core";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class ExportSQLTool {
  private readonly logger = new Logger(ExportSQLTool.name);

  constructor(private readonly diagramState: DiagramStateService) {}

  @Tool({
    name: "export_sql",
    description:
      'Export the diagram as SQL DDL statements for the current database type. Returns CREATE TABLE, CREATE INDEX, ALTER TABLE, and other SQL statements. The SQL format is specific to the database type set in the diagram (MySQL, PostgreSQL, SQLite, MariaDB, MSSQL, OracleSQL); the "generic" database type returns an empty string.',
    parameters: z.object({}),
  })
  async exportSQL(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 25, total: 100 });

      // Rendered here, from the authoritative state, with the core's codec —
      // the same function the GUI handler called, over the same seven-key
      // diagram it used to send. `generic` (and any unknown dialect) yields the
      // empty string; that is documented tool behaviour, not an error.
      //
      // Every dialect works from this state's `relationships`: `exportSQL`
      // normalises the two relationship keys once, before it dispatches (see
      // `withForeignKeys` in packages/diagram-core/src/codecs/sql/shared.ts).
      const diagram = this.diagramState.getState();
      const sql = exportSQL(asCodecDiagram(diagram));

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Exported SQL for database: ${diagram.database}`);

      return {
        success: true,
        message: `SQL exported successfully for ${diagram.database}`,
        sql,
        database: diagram.database,
      };
    } catch (error) {
      this.logger.error("Failed to export SQL", error);
      throw error;
    }
  }
}
