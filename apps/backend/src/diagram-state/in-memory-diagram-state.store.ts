import { Injectable } from "@nestjs/common";
import type { DiagramState } from "@drawdb-mcp/diagram-core";

import type { DiagramStateStore } from "./diagram-state.store";

/**
 * The default {@link DiagramStateStore}: the snapshot lives in the process.
 *
 * Restart loss is an accepted trade-off for now — a diagram is a working
 * document the user re-imports or re-generates, and a durable store (Postgres)
 * is planned for v2/v3. Everything above this class is written against the
 * interface, so that swap touches one provider binding.
 *
 * No cloning on the way in or out: `DiagramStateService` only ever hands over
 * freshly reduced, immutable states from `applyOp`, and the interface forbids
 * mutating them.
 */
@Injectable()
export class InMemoryDiagramStateStore implements DiagramStateStore {
  private snapshot: DiagramState | null = null;

  async load(): Promise<DiagramState | null> {
    return this.snapshot;
  }

  async save(state: DiagramState): Promise<void> {
    this.snapshot = state;
  }
}
