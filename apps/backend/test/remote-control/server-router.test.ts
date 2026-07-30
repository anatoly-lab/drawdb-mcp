// The client -> server router: `submitOp` / `openDiagram` / `pullDiagram`.
//
// WHAT IS ACTUALLY UNDER TEST: the handler BODIES (the exported plain
// functions) plus the error translation, against a REAL `DiagramStateService`
// with a fake store — the point is that the glue forwards to the service and
// maps its failures, not that ORPC can invoke a procedure.
//
// `createServerRouter` is still exercised, but only for what it is: three
// one-line bindings. Its procedures are invoked through ORPC's `call()` so a
// renamed/dropped contract key or a mis-bound handler fails here rather than
// at runtime on the socket.

import { describe, expect, it } from "vitest";
import { call, ORPCError } from "@orpc/server";
import { createEmptyState, DB } from "@drawdb-mcp/diagram-core";
import type { DrawDBTable } from "@drawdb-mcp/diagram-core";

import {
  createServerRouter,
  openDiagram,
  pullDiagram,
  submitOp,
  toOrpcError,
} from "../../src/remote-control";
import { FakeStore, makeService, seqIds, stateWith, table } from "../diagram-state/helpers";

/** A minimal, VALID state payload — what a GUI would offer on connect. */
function offer(tables: DrawDBTable[] = []) {
  return { ...createEmptyState(DB.POSTGRES), tables };
}

describe("submitOp", () => {
  it("applies the op and returns the generation it committed", async () => {
    const service = await makeService(new FakeStore(), seqIds());

    expect(await submitOp(service, { type: "addTable", data: null })).toEqual({ generation: 1 });
    expect(await submitOp(service, { type: "addTable", data: null })).toEqual({ generation: 2 });
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id1", "id3"]);
  });

  it("returns ONLY the generation (the caller already knows what its op did)", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    expect(Object.keys(await submitOp(service, { type: "addTable", data: null }))).toEqual([
      "generation",
    ]);
  });

  it("maps a NOT_FOUND domain error to ORPC NOT_FOUND, message intact", async () => {
    const service = await makeService(new FakeStore(), seqIds());

    const error = await submitOp(service, { type: "deleteTable", id: "ghost" }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe("NOT_FOUND");
    expect((error as ORPCError<string, unknown>).message).toBe('Table with id "ghost" not found');
  });

  it("maps a VALIDATION domain error to ORPC BAD_REQUEST", async () => {
    const service = await makeService(new FakeStore(), seqIds());

    // An area's id must be the next index — a materialized append that breaks
    // the packing is a VALIDATION failure in the core.
    const error = await submitOp(service, {
      type: "addArea",
      data: { id: 5, name: "a", x: 0, y: 0, width: 1, height: 1, color: "#000" },
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe("BAD_REQUEST");
    expect((error as ORPCError<string, unknown>).message).toMatch(/expected 0, got 5/);
  });

  it("maps a REJECTED-RESULT op (loose importDiagram) to BAD_REQUEST too", async () => {
    // The commit invariant in `DiagramStateService` refuses a state the
    // contract could not serialise. It reports the same `VALIDATION` code as a
    // malformed payload, so the GUI sees a client error it can repair by
    // pulling — instead of a store nothing can pull from ever again.
    //
    // The numeric `id` is NOT what fails any more (the reducer re-mints it); the
    // half-a-table around it is. Hence the loose path assertion — the point of
    // this test is the CODE and that the message names the offending entity, not
    // which of its missing keys zod reports first.
    const service = await makeService(new FakeStore(), seqIds());

    const error = await submitOp(service, {
      type: "importDiagram",
      diagram: { tables: [{ id: 3, name: "legacy" }] },
      clearCurrent: true,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe("BAD_REQUEST");
    expect((error as ORPCError<string, unknown>).message).toMatch(/tables\.0\./);
    expect(service.getGeneration()).toBe(0);
  });

  it("does not bump the generation when the op fails", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await submitOp(service, { type: "addTable", data: null });

    await expect(submitOp(service, { type: "deleteTable", id: "ghost" })).rejects.toBeInstanceOf(
      ORPCError,
    );
    expect(service.getGeneration()).toBe(1);
  });

  it("RETHROWS a store failure unchanged (not the caller's fault)", async () => {
    const store = new FakeStore({
      onSave: () => {
        throw new Error("disk full");
      },
    });
    const service = await makeService(store, seqIds());

    const error = await submitOp(service, { type: "addTable", data: null }).catch(
      (e: unknown) => e,
    );

    expect(error).not.toBeInstanceOf(ORPCError);
    expect((error as Error).message).toBe("disk full");
  });
});

describe("toOrpcError", () => {
  it.each([
    ["VALIDATION", "BAD_REQUEST"],
    ["UNSUPPORTED", "BAD_REQUEST"],
    ["NOT_FOUND", "NOT_FOUND"],
  ] as const)("maps %s -> %s and keeps the original as `cause`", async (code, expected) => {
    const { DiagramCoreError } = await import("@drawdb-mcp/diagram-core");
    const original = new DiagramCoreError(code, "boom");

    let thrown: unknown;
    try {
      toOrpcError(original);
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(ORPCError);
    expect((thrown as ORPCError<string, unknown>).code).toBe(expected);
    expect((thrown as ORPCError<string, unknown>).message).toBe("boom");
    expect((thrown as ORPCError<string, unknown>).cause).toBe(original);
  });

  it("rethrows a non-domain error untouched", () => {
    const original = new Error("kaboom");
    expect(() => toOrpcError(original)).toThrow(original);
  });
});

describe("openDiagram", () => {
  it("adopts when the server holds no session", async () => {
    const service = await makeService(new FakeStore());

    const outcome = await openDiagram(service, offer([table("t1")]));

    expect(outcome).toEqual({ mode: "adopted", generation: 1 });
    expect(service.getState().tables.map((t) => t.id)).toEqual(["t1"]);
  });

  it("returns the authoritative state to pull when a session exists", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await submitOp(service, { type: "addTable", data: null });

    const outcome = await openDiagram(service, offer([table("client_only")]));

    expect(outcome.mode).toBe("pull");
    expect(outcome.generation).toBe(1);
    expect(outcome).toMatchObject({ state: service.getState() });
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id1"]);
  });

  it("maps a malformed offer to BAD_REQUEST", async () => {
    const store = new FakeStore();
    const service = await makeService(store);

    const error = await openDiagram(service, { database: 42 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe("BAD_REQUEST");
    expect((error as ORPCError<string, unknown>).message).toMatch(/Invalid diagram state/);
    // Eager validation: nothing was queued or written.
    expect(store.entered).toBe(0);
  });
});

describe("pullDiagram", () => {
  it("returns the live state and its generation", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await submitOp(service, { type: "addTable", data: null });

    const pulled = pullDiagram(service);

    expect(pulled.generation).toBe(1);
    // `toBe`, not `toEqual`: pinning that the read is a cheap ALIAS of the live
    // state, with no defensive clone. That is intended — the wire never sees
    // the alias (ORPC output validation rebuilds + serialises on the way out)
    // and in-process callers inherit getState()'s must-not-mutate contract.
    // If someone adds a clone here, this fails and they must justify the cost.
    expect(pulled.state).toBe(service.getState());
  });

  it("reads a fresh service without needing a session", async () => {
    const service = await makeService(new FakeStore());
    expect(pullDiagram(service)).toEqual({ generation: 0, state: createEmptyState() });
  });

  it("does NOT go through the writer queue", async () => {
    // A read that queued would park behind the stalled save and never resolve
    // synchronously. `pullDiagram` is sync by construction; this pins that it
    // stays that way, and that it reports the PRE-commit state while the
    // write is still in doubt.
    const store = new FakeStore({ onSave: () => new Promise<void>(() => {}) });
    const service = await makeService(store, seqIds());

    void submitOp(service, { type: "addTable", data: null });
    await store.enteredGate(0);

    expect(pullDiagram(service)).toEqual({ generation: 0, state: createEmptyState() });
  });
});

describe("createServerRouter", () => {
  it("binds exactly the contract's three procedures", async () => {
    const router = createServerRouter(await makeService(new FakeStore()));
    expect(Object.keys(router).sort()).toEqual(["openDiagram", "pullDiagram", "submitOp"]);
  });

  it("routes submitOp through ORPC to the service", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    const router = createServerRouter(service);

    const output = await call(router.submitOp, { op: { type: "addTable", data: null } });

    expect(output).toEqual({ generation: 1 });
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id1"]);
  });

  it("routes openDiagram through ORPC, discriminated output intact", async () => {
    const service = await makeService(new FakeStore());
    const router = createServerRouter(service);

    const adopted = await call(router.openDiagram, { state: offer([table("t1")]) });
    expect(adopted).toEqual({ mode: "adopted", generation: 1 });

    const pull = await call(router.openDiagram, { state: offer([table("t2")]) });
    expect(pull.mode).toBe("pull");
    expect(pull).toMatchObject({ generation: 1 });
  });

  it("routes pullDiagram through ORPC", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await service.replaceState(stateWith({ tables: [table("t1")] }));
    const router = createServerRouter(service);

    const output = await call(router.pullDiagram, undefined);

    expect(output.generation).toBe(1);
    expect(output.state.tables.map((t) => t.id)).toEqual(["t1"]);
  });

  it("surfaces the mapped ORPC error through the procedure", async () => {
    const router = createServerRouter(await makeService(new FakeStore(), seqIds()));

    const error = await call(router.submitOp, {
      op: { type: "deleteTable", id: "ghost" },
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe("NOT_FOUND");
  });
});
