// The single-writer queue is the whole concurrency story of the
// backend-as-source-of-truth architecture: MCP tool calls arrive concurrently
// and `applyOp` is a read-modify-write over one field. These tests pin the
// three properties everything else leans on — arrival ORDER, non-INTERLEAVING,
// and store/state ATOMICITY.

import { describe, expect, it } from "vitest";
import { DiagramCoreError } from "@drawdb-mcp/diagram-core";
import type { DrawDBTable } from "@drawdb-mcp/diagram-core";

import { deferred, delay, expectPending, FakeStore, makeService, seqIds } from "./helpers";

describe("single-writer queue: ordering", () => {
  it("applies N concurrent ops in arrival order, not completion order", async () => {
    // Descending save latency: a naive "fire and forget" implementation would
    // let the LAST op commit first. With the queue, saves are serialised, so
    // the only observable order is the order `apply` was called in.
    const latency = [40, 30, 20, 10, 0];
    const store = new FakeStore({ onSave: (_state, i) => delay(latency[i] ?? 0) });
    const service = await makeService(store, seqIds());

    const results = await Promise.all(
      latency.map(() => service.apply({ type: "addTable", data: null })),
    );

    // addTable burns two ids (the table, then its default `id` field), so
    // arrival order is legible straight off the generated ids.
    expect(results.map((t) => t.id)).toEqual(["id1", "id3", "id5", "id7", "id9"]);

    // The reducer appends, so state order == execution order. Matching it to
    // the promise order (== call order) is the actual ordering assertion.
    expect(service.getState().tables.map((t) => t.id)).toEqual(results.map((t) => t.id));
    expect(store.saves.at(-1)).toBe(service.getState());
  });

  it("lets a later op depend on an earlier concurrent one", async () => {
    // Strongest ordering pin available: without serialisation `updateTable`
    // would either NOT_FOUND (op 2 ran first) or be overwritten by op 1's
    // stale base state.
    const store = new FakeStore({ onSave: (_state, i) => delay(i === 0 ? 20 : 0) });
    const service = await makeService(store, seqIds());

    const [created] = await Promise.all([
      service.apply({ type: "addTable", data: null }) as Promise<DrawDBTable>,
      service.apply({ type: "updateTable", id: "id1", updates: { name: "users" } }),
    ]);

    expect(created.id).toBe("id1");
    expect(service.getState().tables[0]?.name).toBe("users");
  });

  it("keeps ordering across mixed apply/replaceState calls", async () => {
    const gate = deferred();
    const store = new FakeStore({ onSave: (_state, i) => (i === 0 ? gate.promise : undefined) });
    const service = await makeService(store, seqIds());

    const first = service.apply({ type: "addTable", data: null });
    const second = service.replaceState({
      database: "postgresql",
      tables: [],
      relationships: [],
      areas: [],
      notes: [],
      enums: [],
      types: [],
    });
    const third = service.apply({ type: "addTable", data: null });

    // Positive signal: op 1's save has started. Negative: op 2's has not.
    await store.enteredGate(0);
    await expectPending(store.enteredGate(1), "the second queued save");

    gate.resolve();
    await Promise.all([first, second, third]);

    // replaceState wiped the first table; the third op then ran on the
    // replacement, so exactly one table survives — and it is not id1.
    expect(store.saves).toHaveLength(3);
    expect(service.getState().database).toBe("postgresql");
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id3"]);
  });
});

describe("single-writer queue: serialisation", () => {
  it("does not start a second apply until the first save has resolved", async () => {
    const gate = deferred();
    const ids = seqIds();
    let idsIssued = 0;
    const countingIds = () => {
      idsIssued += 1;
      return ids();
    };

    const store = new FakeStore({
      onSave: (_state, i) => (i === 0 ? gate.promise : undefined),
    });
    const service = await makeService(store, countingIds);

    const first = service.apply({ type: "addTable", data: null });
    const second = service.apply({ type: "addTable", data: null });

    // No timer: wait for the real "save 0 started" signal, however long the
    // service takes to get there.
    await store.enteredGate(0);

    // The second task has neither reached the store...
    await expectPending(store.enteredGate(1), "the second apply's save");
    await expectPending(second, "the second apply");
    // ...nor even run the REDUCER (addTable would have taken two more ids).
    expect(idsIssued).toBe(2);
    // ...and the first has not committed either — commit happens after save.
    expect(service.getState().tables).toHaveLength(0);

    gate.resolve();
    await Promise.all([first, second]);

    expect(store.saves).toHaveLength(2);
    expect(service.getState().tables).toHaveLength(2);
  });

  it("commits only after the store confirms, so getState never shows an unpersisted table", async () => {
    const gate = deferred();
    const store = new FakeStore({ onSave: () => gate.promise });
    const service = await makeService(store, seqIds());

    const pending = service.apply({ type: "addTable", data: null });

    // Entered but not completed — no timing assumption in either direction.
    await store.enteredGate(0);
    expect(store.saves).toHaveLength(0);
    expect(service.getState().tables).toEqual([]);
    await expectPending(pending, "the gated apply");

    gate.resolve();
    await pending;
    expect(service.getState().tables).toHaveLength(1);
  });
});

describe("single-writer queue: atomicity", () => {
  it("leaves the in-memory state untouched when the save rejects", async () => {
    const store = new FakeStore({
      onSave: (_state, i) => {
        if (i === 1) throw new Error("store is on fire");
      },
    });
    const service = await makeService(store, seqIds());

    await service.apply({ type: "addTable", data: null });
    const committed = service.getState();

    await expect(service.apply({ type: "addTable", data: null })).rejects.toThrow(
      "store is on fire",
    );

    // Identity, not deep equality: the failed op must not have swapped the
    // reference either.
    expect(service.getState()).toBe(committed);
    expect(store.snapshot).toBe(committed);
    expect(service.getState().tables).toHaveLength(1);
  });

  it("does not poison the queue: ops behind a failed one still run", async () => {
    const store = new FakeStore({
      onSave: (_state, i) => {
        if (i === 0) throw new Error("transient");
      },
    });
    const service = await makeService(store, seqIds());

    const failed = service.apply({ type: "addTable", data: null });
    const next = service.apply({ type: "addTable", data: null });

    await expect(failed).rejects.toThrow("transient");
    await expect(next).resolves.toMatchObject({ id: "id3" });
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id3"]);
  });

  it("does not touch the store when the op is rejected by the reducer", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    // Malformed payload -> VALIDATION; unaddressable entity -> NOT_FOUND.
    // Both must fail before anything is persisted.
    await expect(service.apply({ type: "addTable" } as never)).rejects.toMatchObject({
      name: "DiagramCoreError",
      code: "VALIDATION",
    });
    await expect(service.apply({ type: "deleteTable", id: "nope" })).rejects.toMatchObject({
      name: "DiagramCoreError",
      code: "NOT_FOUND",
    });
    await expect(service.apply({ type: "deleteTable", id: "nope" })).rejects.toBeInstanceOf(
      DiagramCoreError,
    );

    expect(store.entered).toBe(0);
    expect(service.getState().tables).toEqual([]);
  });
});
