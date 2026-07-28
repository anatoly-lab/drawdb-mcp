import { describe, expect, it } from "vitest";
import { createEmptyState, DB, DiagramCoreError } from "@drawdb-mcp/diagram-core";
import type { DrawDBTable } from "@drawdb-mcp/diagram-core";

import { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import { field, FakeStore, makeService, seqIds, stateWith, table } from "./helpers";

describe("module init", () => {
  it("starts from an empty diagram when the store has nothing", async () => {
    const store = new FakeStore();
    const service = await makeService(store);

    expect(store.loadCalls).toBe(1);
    expect(service.getState()).toEqual(createEmptyState());
    expect(service.getState().database).toBe(DB.GENERIC);
  });

  it("restores the persisted snapshot", async () => {
    const persisted = stateWith({ database: DB.POSTGRES, tables: [table("t1"), table("t2")] });
    const store = new FakeStore({}, persisted);
    const service = await makeService(store);

    expect(service.getState()).toBe(persisted);
  });

  it("fails init loudly when the store cannot be read", async () => {
    // A store that is merely unreachable must not degrade to "empty diagram" —
    // that would look like data loss to the user. Boot fails instead.
    const store = new FakeStore({
      onLoad: () => {
        throw new Error("store unreachable");
      },
    });

    await expect(makeService(store)).rejects.toThrow("store unreachable");
  });

  it("does not persist anything on init", async () => {
    const store = new FakeStore();
    await makeService(store);
    expect(store.entered).toBe(0);
  });
});

describe("getState", () => {
  it("returns the state produced by the last applied op", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;
    await service.apply({ type: "updateTable", id: created.id, updates: { name: "users" } });

    expect(service.getState().tables).toEqual([{ ...created, name: "users" }]);
    // The snapshot handed to the store is the very object `getState` returns.
    expect(store.snapshot).toBe(service.getState());
  });

  it("returns a new object per mutation (the reducer is immutable)", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    const before = service.getState();
    await service.apply({ type: "addTable", data: null });

    expect(service.getState()).not.toBe(before);
    expect(before.tables).toEqual([]);
  });
});

describe("core deps wiring", () => {
  it("back-fills a sized field's default size (applyFieldTypeDefaults: withTypeDefaults)", async () => {
    // The MCP boundary has always applied type defaults; the state layer that
    // replaces it must too, or MCP-created VARCHARs land with size: undefined.
    const service = await makeService(new FakeStore(), seqIds());
    await service.apply({ type: "setDatabase", database: DB.MYSQL });
    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;

    await service.apply({
      type: "addField",
      tableId: created.id,
      field: field("f1", { name: "email", type: "VARCHAR" }),
    });

    const added = service.getState().tables[0]?.fields.at(-1);
    expect(added).toMatchObject({ name: "email", type: "VARCHAR", size: 255 });
  });

  it("keeps a caller-provided size", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await service.apply({ type: "setDatabase", database: DB.MYSQL });
    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;

    await service.apply({
      type: "addField",
      tableId: created.id,
      field: { ...field("f1", { name: "code", type: "VARCHAR" }), size: 12 },
    });

    expect(service.getState().tables[0]?.fields.at(-1)).toMatchObject({ size: 12 });
  });

  it("spawns entities at the origin (headless: no viewport pan)", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;
    expect([created.x, created.y]).toEqual([0, 0]);
  });

  it("defaults to nanoid ids when nothing is injected", async () => {
    const service = new DiagramStateService(new FakeStore());
    await service.onModuleInit();
    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;

    expect(created.id).toMatch(/^[\w-]{21}$/);
    expect(created.name).toBe(`table_${created.id}`);
  });
});

describe("replaceState", () => {
  it("replaces and persists the whole state", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    await service.apply({ type: "addTable", data: null });

    const replacement = stateWith({ database: DB.POSTGRES, tables: [table("t9")] });
    await service.replaceState(replacement);

    expect(service.getState()).toEqual(replacement);
    expect(store.snapshot).toBe(service.getState());
    expect(store.saves).toHaveLength(2);
  });

  it("stores the PARSED value, so the state is normalised like an op payload", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    const replacement = stateWith({ tables: [table("t9")] });

    await service.replaceState(replacement);

    // zod rebuilds the known keys: equal by value, not by reference.
    expect(service.getState()).not.toBe(replacement);
    expect(service.getState()).toEqual(replacement);
  });

  it("keeps unknown keys (the schema is loose)", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await service.replaceState({ ...createEmptyState(), pan: { x: 5, y: 6 } });

    expect(service.getState()).toMatchObject({ pan: { x: 5, y: 6 } });
  });

  it("does not alias the caller's objects (deep-cloned on the way in)", async () => {
    // The two places zod does NOT rebuild: unknown ROOT keys of the loose
    // schema, and `z.unknown()` elements (table `indices`). Without the clone
    // a caller holding a reference could edit committed state after the fact —
    // which is exactly what chunk 5's GUI handoff will be doing.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    const indices = [{ name: "idx_email", fields: ["email"] }];
    const caller = {
      ...createEmptyState(),
      pan: { x: 1, y: 2 },
      tables: [table("t1", { indices })],
    };

    await service.replaceState(caller);
    const committed = service.getState();

    caller.pan.x = 999;
    indices[0]!.name = "mutated";
    caller.tables[0]!.fields.push(field("sneaky"));

    expect(committed).toMatchObject({ pan: { x: 1, y: 2 } });
    expect(committed.tables[0]?.indices).toEqual([{ name: "idx_email", fields: ["email"] }]);
    expect(committed.tables[0]?.fields).toHaveLength(1);
    // The store holds the same detached snapshot, not the caller's object.
    expect(store.snapshot).toBe(committed);
  });

  it("rejects a malformed state with a VALIDATION DiagramCoreError and leaves the state alone", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;
    const committed = service.getState();

    await expect(
      service.replaceState({ ...createEmptyState(), tables: [{ id: 1 }] }),
    ).rejects.toMatchObject({ name: "DiagramCoreError", code: "VALIDATION" });
    await expect(service.replaceState(null)).rejects.toBeInstanceOf(DiagramCoreError);

    expect(service.getState()).toBe(committed);
    expect(service.getState().tables[0]?.id).toBe(created.id);
    expect(store.entered).toBe(1); // only the addTable save
  });
});
