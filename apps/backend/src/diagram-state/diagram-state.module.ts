import { Module } from "@nestjs/common";

import { DiagramStateService } from "./diagram-state.service";
import { DIAGRAM_STATE_STORE } from "./diagram-state.store";
import { InMemoryDiagramStateStore } from "./in-memory-diagram-state.store";

/**
 * The backend's diagram state layer.
 *
 * Binds the in-memory store to the {@link DIAGRAM_STATE_STORE} seam — swapping
 * in Redis/Postgres later is a one-line change here.
 *
 * Only `DiagramStateService` is exported. The store binding stays PRIVATE on
 * purpose: the service is the single writer, and a second injector of the
 * store would be able to write behind the queue's back, which is exactly the
 * failure mode the queue exists to prevent.
 *
 * Imported by `AppModule` (boot + restore), by the `OrpcWsModule` factory (to
 * resolve the service for the GUI-facing router) and by
 * `McpPrimitivesDrawDBModule` (every tool reads or writes through it). Static
 * module, so all three resolve the same singleton.
 */
@Module({
  providers: [
    { provide: DIAGRAM_STATE_STORE, useClass: InMemoryDiagramStateStore },
    DiagramStateService,
  ],
  exports: [DiagramStateService],
})
export class DiagramStateModule {}
