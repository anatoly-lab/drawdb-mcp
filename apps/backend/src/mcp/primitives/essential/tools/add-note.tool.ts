import { Injectable, Logger } from "@nestjs/common";
import { Tool } from "@rekog/mcp-nest";
import type { Context } from "@rekog/mcp-nest";
import { z } from "zod";
import { DrawDBClientService } from "@/drawdb";
import { DiagramStateService } from "@/diagram-state";

@Injectable()
export class AddNoteTool {
  private readonly logger = new Logger(AddNoteTool.name);

  constructor(
    private readonly diagramState: DiagramStateService,
    private readonly drawdbClient: DrawDBClientService,
  ) {}

  @Tool({
    name: "add_note",
    description:
      "Add a sticky note to the diagram for annotations, comments, or documentation. Useful for explaining design decisions.",
    parameters: z.object({
      // Defaults are the ones diagram-core actually produces for a headless
      // caller (`applyAddNote` with `data: null` and the origin pan): x is the
      // pan, y is the pan minus half the note's height, which for a backend
      // with no viewport is (0, -44).
      title: z.string().describe("Note title (used as identifier for updates/deletes)"),
      content: z.string().describe("Note content/text"),
      x: z.number().optional().describe("X coordinate on canvas (optional, defaults to 0)"),
      y: z.number().optional().describe("Y coordinate on canvas (optional, defaults to -44)"),
      color: z.string().optional().describe("Note color (optional, defaults to #fcf7ac)"),
      width: z.number().optional().describe("Note width in pixels (optional, defaults to 180)"),
      height: z.number().optional().describe("Note height in pixels (optional, defaults to 88)"),
    }),
  })
  async addNote(input: any, context: Context) {
    try {
      await context.reportProgress({ progress: 10, total: 100 });

      // Step 1: Create default note (the core assigns the next array index as
      // the id — notes have no nanoid).
      const createdNote = await this.diagramState.apply({
        type: "addNote",
        data: null,
        addToHistory: true,
      });

      await context.reportProgress({ progress: 50, total: 100 });

      // Step 2: Update the note with custom properties
      const updates = {
        title: input.title,
        content: input.content,
        x: input.x ?? createdNote.x,
        y: input.y ?? createdNote.y,
        color: input.color || createdNote.color,
        width: input.width ?? createdNote.width,
        height: input.height ?? createdNote.height,
      };

      await this.diagramState.apply({
        type: "updateNote",
        id: createdNote.id.toString(),
        updates,
      });

      // ONE push of the finished note — same index-id contract as areas, and
      // the same recovery story: the GUI's handler runs the core's guard
      // (`data.id` must be the next index) and rejects a drifted push, which is
      // logged here as a warning and swallowed. The GUI is left untouched and
      // silent about it; it catches up on the next reconnect, when it adopts the
      // authoritative state.
      const finalNote =
        this.diagramState.getState().notes.find((n: any) => n.id === createdNote.id) ?? createdNote;
      await this.drawdbClient.push("addNote", { data: finalNote, addToHistory: true });

      await context.reportProgress({ progress: 100, total: 100 });

      this.logger.log(`Note added successfully with ID: ${createdNote.id}`);

      return {
        success: true,
        message: "Note added successfully",
        noteId: createdNote.id,
      };
    } catch (error) {
      this.logger.error("Failed to add note", error);
      throw error;
    }
  }
}
