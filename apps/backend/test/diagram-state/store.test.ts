import { describe, expect, it } from "vitest";
import { createEmptyState } from "@drawdb-mcp/diagram-core";

import { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import { InMemoryDiagramStateStore } from "../../src/diagram-state/in-memory-diagram-state.store";
import { seqIds, stateWith, table } from "./helpers";

describe("InMemoryDiagramStateStore", () => {
  it("loads null until something is saved", async () => {
    const store = new InMemoryDiagramStateStore();
    await expect(store.load()).resolves.toBeNull();
  });

  it("round-trips the exact snapshot it was given", async () => {
    const store = new InMemoryDiagramStateStore();
    const state = stateWith({ tables: [table("t1")] });

    await store.save(state);

    // Identity: the store does not clone. The interface forbids mutating a
    // saved state, so cloning would be pure overhead.
    await expect(store.load()).resolves.toBe(state);
  });

  it("keeps only the latest snapshot (whole-snapshot semantics)", async () => {
    const store = new InMemoryDiagramStateStore();
    const first = createEmptyState();
    const second = stateWith({ tables: [table("t1")] });

    await store.save(first);
    await store.save(second);

    await expect(store.load()).resolves.toBe(second);
  });

  it("is what the service persists through end to end", async () => {
    const store = new InMemoryDiagramStateStore();
    const service = new DiagramStateService(store, { generateId: seqIds() });
    await service.onModuleInit();

    await service.apply({ type: "addTable", data: null });
    await expect(store.load()).resolves.toBe(service.getState());

    // A second service over the same store resumes where the first left off —
    // the restart-survival property a Redis/Postgres swap must preserve.
    const resumed = new DiagramStateService(store, { generateId: seqIds() });
    await resumed.onModuleInit();
    expect(resumed.getState()).toBe(service.getState());
  });
});
