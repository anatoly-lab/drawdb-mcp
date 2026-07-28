import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class AddAreaTool {
  private readonly logger = new Logger(AddAreaTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "add_area",
    description:
      "Add a rectangular area to the diagram for grouping related tables. Use this to visually organize tables by domain or module.",
    parameters: z.object({
      // Defaults are the ones diagram-core actually produces for a headless
      // caller (`applyAddArea` with `data: null` and the origin pan): the area
      // is CENTRED on the pan, which for a backend with no viewport is (0, 0),
      // hence the negative corner.
      name: z.string().describe("Area name/label"),
      x: z.number().optional().describe("X coordinate on canvas (optional, defaults to -100)"),
      y: z.number().optional().describe("Y coordinate on canvas (optional, defaults to -100)"),
      width: z.number().optional().describe("Area width in pixels (optional, defaults to 200)"),
      height: z.number().optional().describe("Area height in pixels (optional, defaults to 200)"),
      color: z.string().optional().describe("Area color (optional, defaults to #175e7a)"),
    }),
  })
  async addArea(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      // Step 1: Create default area (the core assigns the next array index as
      // the id — areas have no nanoid).
      const createdArea = await this.diagramState.apply({
        type: "addArea",
        data: null,
        addToHistory: true,
      });

      await context.reportProgress({ progress: 50, total: 100 });

      // Step 2: Update the area with custom properties
      const updates = {
        name: input.name,
        x: input.x ?? createdArea.x,
        y: input.y ?? createdArea.y,
        width: input.width ?? createdArea.width,
        height: input.height ?? createdArea.height,
        color: input.color || createdArea.color,
      };

      await this.diagramState.apply({
        type: "updateArea",
        id: createdArea.id.toString(),
        updates,
      });

      // ONE push of the finished area. `data.id` must equal the GUI's
      // `areas.length` — area ids ARE the array index — and the GUI's handler
      // enforces that with the core's own guard before committing.
      //
      // WHAT HAPPENS WHEN THE TWO SIDES HAVE DRIFTED: the handler rejects, the
      // push is logged as a warning and swallowed, and the GUI is left exactly
      // as it was. NOTHING TELLS THE USER — the tab simply does not show this
      // area until it reconnects and adopts the authoritative state. The
      // backend's copy is correct either way, which is the property that
      // matters.
      const finalArea =
        this.diagramState.getState().areas.find((a: any) => a.id === createdArea.id) ?? createdArea;
      await this.drawdbClient.push("addArea", { data: finalArea, addToHistory: true });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Area "${input.name}" added successfully with ID: ${createdArea.id}`);

      return {
        success: true,
        message: `Area "${input.name}" added successfully`,
        areaId: createdArea.id,
      };
    } catch (error) {
      this.logger.error("Failed to add area", error);
      throw error;
    }
  }
}
