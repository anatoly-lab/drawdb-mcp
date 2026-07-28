import { DynamicModule, Module } from "@nestjs/common";
import { McpModule } from "@rekog/mcp-nest";
import { DrawDBModule } from "@/drawdb";
import { DiagramStateModule } from "@/diagram-state";
import { AddTableTool } from "./tools/add-table.tool";
import { UpdateTableTool } from "./tools/update-table.tool";
import { DeleteTableTool } from "./tools/delete-table.tool";
import { GetDiagramTool } from "./tools/get-diagram.tool";
import { AddRelationshipTool } from "./tools/add-relationship.tool";
import { UpdateRelationshipTool } from "./tools/update-relationship.tool";
import { DeleteRelationshipTool } from "./tools/delete-relationship.tool";
import { AddFieldTool } from "./tools/add-field.tool";
import { UpdateFieldTool } from "./tools/update-field.tool";
import { DeleteFieldTool } from "./tools/delete-field.tool";
import { AddNoteTool } from "./tools/add-note.tool";
import { UpdateNoteTool } from "./tools/update-note.tool";
import { DeleteNoteTool } from "./tools/delete-note.tool";
import { AddAreaTool } from "./tools/add-area.tool";
import { UpdateAreaTool } from "./tools/update-area.tool";
import { DeleteAreaTool } from "./tools/delete-area.tool";
import { AddEnumTool } from "./tools/add-enum.tool";
import { UpdateEnumTool } from "./tools/update-enum.tool";
import { DeleteEnumTool } from "./tools/delete-enum.tool";
import { AddTypeTool } from "./tools/add-type.tool";
import { UpdateTypeTool } from "./tools/update-type.tool";
import { DeleteTypeTool } from "./tools/delete-type.tool";
import { ExportDiagramTool } from "./tools/export-diagram.tool";
import { ImportDiagramTool } from "./tools/import-diagram.tool";
import { GetTableTool } from "./tools/get-table.tool";
import { ExportSQLTool } from "./tools/export-sql.tool";
import { ExportDBMLTool } from "./tools/export-dbml.tool";
import { ImportDBMLTool } from "./tools/import-dbml.tool";
import { SetDatabaseTool } from "./tools/set-database.tool";

const MCP_PRIMITIVES = [
  AddTableTool,
  UpdateTableTool,
  DeleteTableTool,
  GetDiagramTool,
  GetTableTool,
  AddRelationshipTool,
  UpdateRelationshipTool,
  DeleteRelationshipTool,
  AddFieldTool,
  UpdateFieldTool,
  DeleteFieldTool,
  AddNoteTool,
  UpdateNoteTool,
  DeleteNoteTool,
  AddAreaTool,
  UpdateAreaTool,
  DeleteAreaTool,
  AddEnumTool,
  UpdateEnumTool,
  DeleteEnumTool,
  AddTypeTool,
  UpdateTypeTool,
  DeleteTypeTool,
  ExportDiagramTool,
  ImportDiagramTool,
  ExportSQLTool,
  ExportDBMLTool,
  ImportDBMLTool,
  SetDatabaseTool,
];

/**
 * MCP Primitives for DrawDB.
 *
 * Every tool injects `DiagramStateService` (the authoritative diagram) and,
 * where it writes, `DrawDBClientService` (the one-way push onto a connected
 * GUI). `DiagramStateModule` is a static module, so this import resolves the
 * same singleton `AppModule` boots and restores.
 */
@Module({})
export class McpPrimitivesDrawDBModule {
  static forRoot(serverName: string): DynamicModule {
    return {
      module: McpPrimitivesDrawDBModule,
      imports: [DrawDBModule, DiagramStateModule, McpModule.forFeature(MCP_PRIMITIVES, serverName)],
      providers: [...MCP_PRIMITIVES],
      exports: [DrawDBModule, DiagramStateModule, ...MCP_PRIMITIVES],
    };
  }
}

export * from "./tools/add-table.tool";
export * from "./tools/update-table.tool";
export * from "./tools/delete-table.tool";
export * from "./tools/get-diagram.tool";
export * from "./tools/add-relationship.tool";
export * from "./tools/update-relationship.tool";
export * from "./tools/delete-relationship.tool";
export * from "./tools/add-field.tool";
export * from "./tools/update-field.tool";
export * from "./tools/delete-field.tool";
export * from "./tools/add-note.tool";
export * from "./tools/update-note.tool";
export * from "./tools/delete-note.tool";
export * from "./tools/add-area.tool";
export * from "./tools/update-area.tool";
export * from "./tools/delete-area.tool";
export * from "./tools/add-enum.tool";
export * from "./tools/update-enum.tool";
export * from "./tools/delete-enum.tool";
export * from "./tools/add-type.tool";
export * from "./tools/update-type.tool";
export * from "./tools/delete-type.tool";
export * from "./tools/export-diagram.tool";
export * from "./tools/import-diagram.tool";
export * from "./tools/get-table.tool";
export * from "./tools/export-sql.tool";
export * from "./tools/export-dbml.tool";
export * from "./tools/import-dbml.tool";
export * from "./tools/set-database.tool";
