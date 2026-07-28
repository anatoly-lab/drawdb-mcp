import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CALL_TIMEOUT_MS,
  DEBOUNCE_MS,
  MAX_WAIT_MS,
  getGeneration,
  getTransport,
  getTransportEpoch,
  onError,
  reset,
  setGeneration,
  setTransport,
  submitOp,
} from "../src/sync/opQueue";
import { runAsRemote } from "../src/sync/remoteOrigin";

/**
 * A stand-in for the ORPC client's `submitOp`. Records every op it is handed
 * and, by default, resolves with a rising generation. `defer()` switches it to
 * manual control so single-flight can be observed.
 */
function createTransport() {
  const calls = [];
  let generation = 0;
  let pending = null;

  const rpc = {
    submitOp: ({ op }) => {
      calls.push(op);
      if (rpc.deferred) {
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
        });
      }
      generation += 1;
      return Promise.resolve({ generation });
    },
  };
  rpc.deferred = false;
  rpc.calls = calls;
  rpc.settle = (value) => {
    const p = pending;
    pending = null;
    generation += 1;
    p.resolve(value ?? { generation });
  };
  rpc.fail = (error) => {
    const p = pending;
    pending = null;
    p.reject(error);
  };
  return rpc;
}

const update = (id, updates) => ({ type: "updateTable", id, updates });

/** Let the debounce elapse and every resulting microtask drain. */
async function tick(ms = DEBOUNCE_MS) {
  await vi.advanceTimersByTimeAsync(ms);
}

let rpc;

beforeEach(() => {
  vi.useFakeTimers();
  reset();
  rpc = createTransport();
  setTransport(rpc);
});

afterEach(() => {
  setTransport(null);
  reset();
  vi.useRealTimers();
});

describe("opQueue / dropping", () => {
  it("drops ops while there is no transport", async () => {
    setTransport(null);
    submitOp(update("t1", { name: "a" }));
    submitOp({ type: "deleteTable", id: "t1" });
    setTransport(rpc);
    await tick(MAX_WAIT_MS);
    expect(rpc.calls).toEqual([]);
  });

  it("drops ops produced while a server->client push is being applied", async () => {
    runAsRemote(() => {
      submitOp(update("t1", { name: "echo" }));
    });
    await tick(MAX_WAIT_MS);
    expect(rpc.calls).toEqual([]);
  });
});

describe("opQueue / coalescing", () => {
  it("merges consecutive updates to the SAME entity, last write winning", async () => {
    submitOp(update("t1", { name: "a", x: 1 }));
    submitOp(update("t1", { name: "b" }));
    await tick();
    expect(rpc.calls).toEqual([{ type: "updateTable", id: "t1", updates: { name: "b", x: 1 } }]);
  });

  it("merges ACROSS an intervening update to a different entity", async () => {
    submitOp(update("t1", { name: "a" }));
    submitOp(update("t2", { name: "other" }));
    submitOp(update("t1", { x: 9 }));
    await tick();
    expect(rpc.calls).toEqual([
      { type: "updateTable", id: "t1", updates: { name: "a", x: 9 } },
      { type: "updateTable", id: "t2", updates: { name: "other" } },
    ]);
  });

  it("does NOT merge across a non-coalescable op", async () => {
    submitOp(update("t1", { name: "a" }));
    submitOp({ type: "addField", tableId: "t1", field: { id: "f1" } });
    submitOp(update("t1", { name: "b" }));
    await tick();
    expect(rpc.calls).toEqual([
      { type: "updateTable", id: "t1", updates: { name: "a" } },
      { type: "addField", tableId: "t1", field: { id: "f1" } },
      { type: "updateTable", id: "t1", updates: { name: "b" } },
    ]);
  });

  it("keys updateField by table AND field", async () => {
    const field = (tableId, fieldId, updates) => ({
      type: "updateField",
      tableId,
      fieldId,
      updates,
    });
    submitOp(field("t1", "f1", { name: "a" }));
    submitOp(field("t1", "f2", { name: "b" }));
    submitOp(field("t1", "f1", { type: "INT" }));
    await tick();
    expect(rpc.calls).toEqual([
      field("t1", "f1", { name: "a", type: "INT" }),
      field("t1", "f2", { name: "b" }),
    ]);
  });

  it("never merges into the op that is already on the wire", async () => {
    rpc.deferred = true;
    submitOp(update("t1", { name: "a" }));
    await tick();
    expect(rpc.calls).toHaveLength(1);

    submitOp(update("t1", { name: "b" }));
    rpc.deferred = false;
    rpc.settle();
    await tick();

    expect(rpc.calls).toEqual([
      { type: "updateTable", id: "t1", updates: { name: "a" } },
      { type: "updateTable", id: "t1", updates: { name: "b" } },
    ]);
  });
});

describe("opQueue / scheduling", () => {
  it("holds a coalescable op for the debounce", async () => {
    submitOp(update("t1", { name: "a" }));
    await tick(DEBOUNCE_MS - 1);
    expect(rpc.calls).toEqual([]);
    await tick(1);
    expect(rpc.calls).toHaveLength(1);
  });

  it("flushes a non-coalescable op immediately", async () => {
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(0);
    expect(rpc.calls).toEqual([{ type: "deleteTable", id: "t1" }]);
  });

  it("caps a continuous update stream at MAX_WAIT_MS", async () => {
    // Re-submitting inside the debounce window would postpone the send
    // forever without the max-wait ceiling.
    for (let elapsed = 0; elapsed < MAX_WAIT_MS; elapsed += DEBOUNCE_MS - 20) {
      submitOp(update("t1", { x: elapsed }));
      await tick(DEBOUNCE_MS - 20);
    }
    expect(rpc.calls).toHaveLength(1);
  });
});

describe("opQueue / ordering and single flight", () => {
  it("sends ops in submission order", async () => {
    submitOp({ type: "addTable", data: { id: "t1" } });
    submitOp(update("t1", { name: "a" }));
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(MAX_WAIT_MS);
    expect(rpc.calls.map((op) => op.type)).toEqual(["addTable", "updateTable", "deleteTable"]);
  });

  it("keeps exactly one call in flight", async () => {
    rpc.deferred = true;
    submitOp({ type: "addTable", data: { id: "t1" } });
    submitOp({ type: "addTable", data: { id: "t2" } });
    await tick(MAX_WAIT_MS);
    expect(rpc.calls).toHaveLength(1);

    rpc.deferred = false;
    rpc.settle();
    await tick(0);
    expect(rpc.calls).toHaveLength(2);
  });

  it("DROPS what is left in the buffer when the transport goes away mid-drain", async () => {
    // Buffer an op while connected, then pull the transport out from under the
    // drain: the next iteration finds `transport === null` and clears the rest
    // rather than holding it for a socket that may never come back.
    rpc.deferred = true;
    submitOp({ type: "addTable", data: { id: "t1" } });
    await tick(0);
    expect(rpc.calls).toHaveLength(1);

    submitOp({ type: "addTable", data: { id: "t2" } });
    setTransport(null);
    rpc.deferred = false;
    rpc.settle();
    await tick(MAX_WAIT_MS);

    expect(rpc.calls).toHaveLength(1); // t2 never went out

    // And it is really gone, not merely deferred: re-installing the transport
    // does not resurrect it.
    setTransport(rpc);
    await tick(MAX_WAIT_MS);
    expect(rpc.calls).toHaveLength(1);
  });

  it("records the generation each commit reports", async () => {
    submitOp({ type: "addTable", data: { id: "t1" } });
    submitOp({ type: "addTable", data: { id: "t2" } });
    await tick(MAX_WAIT_MS);
    expect(getGeneration()).toBe(2);
  });

  it("reset() forgets the generation and the buffer", async () => {
    setGeneration(7);
    expect(getGeneration()).toBe(7);
    rpc.deferred = true;
    submitOp({ type: "addTable", data: { id: "t1" } });
    submitOp({ type: "addTable", data: { id: "t2" } });
    await tick(0);

    reset();
    rpc.deferred = false;
    rpc.settle();
    await tick(MAX_WAIT_MS);

    expect(getGeneration()).toBeNull();
    // Only the op that was already on the wire was ever sent.
    expect(rpc.calls).toHaveLength(1);
  });
});

describe("opQueue / failures", () => {
  let seen;
  let unsubscribe;

  beforeEach(() => {
    seen = [];
    unsubscribe = onError((kind, error) => seen.push({ kind, error }));
  });

  afterEach(() => unsubscribe());

  it("classifies an ORPC BAD_REQUEST as an application error", async () => {
    rpc.deferred = true;
    submitOp({ type: "addTable", data: { id: "t1" } });
    await tick(0);
    rpc.fail(new ORPCError("BAD_REQUEST", { message: 'Table with id "t1" already exists' }));
    await tick(0);
    expect(seen.map((e) => e.kind)).toEqual(["application"]);
  });

  it("classifies an ORPC NOT_FOUND as an application error", async () => {
    rpc.deferred = true;
    submitOp({ type: "deleteTable", id: "gone" });
    await tick(0);
    rpc.fail(new ORPCError("NOT_FOUND", { message: "Table not found" }));
    await tick(0);
    expect(seen.map((e) => e.kind)).toEqual(["application"]);
  });

  it("classifies a LinkNotReadyError as a transport error", async () => {
    const notReady = new Error("WebSocket is not open");
    notReady.name = "LinkNotReadyError";
    rpc.deferred = true;
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(0);
    rpc.fail(notReady);
    await tick(0);
    expect(seen.map((e) => e.kind)).toEqual(["transport"]);
  });

  it("classifies an unknown rejection as a transport error", async () => {
    rpc.deferred = true;
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(0);
    rpc.fail(new Error("socket closed"));
    await tick(0);
    expect(seen.map((e) => e.kind)).toEqual(["transport"]);
  });

  it("aborts and reports a call that outlives CALL_TIMEOUT_MS", async () => {
    rpc.deferred = true;
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(0);
    expect(seen).toEqual([]);
    // The fake transport ignores the signal, so drive the rejection the way a
    // real ORPC link would once its signal aborts.
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
    const abort = new Error("This operation was aborted");
    abort.name = "AbortError";
    rpc.fail(abort);
    await tick(0);
    expect(seen.map((e) => e.kind)).toEqual(["transport"]);
  });

  it("sends an op an error listener submits (the owner's repair)", async () => {
    const off = onError(() => submitOp({ type: "importDiagram", diagram: {}, clearCurrent: true }));
    rpc.deferred = true;
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(0);
    rpc.fail(new ORPCError("NOT_FOUND", { message: "nope" }));
    rpc.deferred = false;
    await tick(MAX_WAIT_MS);
    off();
    expect(rpc.calls.map((op) => op.type)).toEqual(["deleteTable", "importDiagram"]);
  });

  it("DROPS everything queued behind a failed op", async () => {
    rpc.deferred = true;
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(0);
    submitOp({ type: "deleteTable", id: "t2" });
    submitOp({ type: "deleteTable", id: "t3" });

    rpc.fail(new ORPCError("NOT_FOUND", { message: "nope" }));
    rpc.deferred = false;
    await tick(MAX_WAIT_MS);

    expect(rpc.calls).toEqual([{ type: "deleteTable", id: "t1" }]);
    expect(seen).toHaveLength(1);
  });
});

/**
 * The primitive `SyncBridge`'s repair depends on: it borrows the transport for
 * the duration of a `pullDiagram` and must be able to tell, before giving it
 * back, whether the connection effect installed one of its own in the meantime.
 * Restoring over a newer decision would resurrect a socket that is gone.
 */
describe("opQueue / transport epoch", () => {
  it("exposes the installed transport", () => {
    expect(getTransport()).toBe(rpc);
    setTransport(null);
    expect(getTransport()).toBeNull();
  });

  it("bumps the epoch on EVERY install, including repeats and nulls", () => {
    const start = getTransportEpoch();
    setTransport(null);
    expect(getTransportEpoch()).toBe(start + 1);
    setTransport(rpc);
    expect(getTransportEpoch()).toBe(start + 2);
    // Re-installing the SAME client still counts: "removed then restored" is a
    // real sequence and must not read as "nobody touched it".
    setTransport(rpc);
    expect(getTransportEpoch()).toBe(start + 3);
  });

  it("lets a borrower detect that someone else took over", () => {
    // Borrow, exactly as the repair does.
    const borrowed = getTransport();
    setTransport(null);
    const epoch = getTransportEpoch();

    // Nobody interfered: the borrower may restore.
    expect(getTransportEpoch()).toBe(epoch);
    setTransport(borrowed);
    expect(getTransport()).toBe(rpc);

    // Borrow again, then let the connection effect install a different client.
    setTransport(null);
    const epoch2 = getTransportEpoch();
    const reconnected = createTransport();
    setTransport(reconnected);
    expect(getTransportEpoch()).not.toBe(epoch2);
    // The borrower sees the change and leaves the newer transport alone.
    expect(getTransport()).toBe(reconnected);
  });
});

/**
 * The failure mode the repair's "borrow or bail" check exists to prevent.
 *
 * Kept as an executable description rather than a guard test: the check itself
 * lives in `SyncBridge.run()` (not a pure unit), but what makes it load-bearing
 * is a property of the queue, and that IS testable here — a transport of `null`
 * is indistinguishable from "disconnected", so a borrower that captured `null`
 * and later restored it leaves a live socket with a queue that silently drops
 * everything, forever.
 */
describe("opQueue / why a borrower must never capture a null transport", () => {
  it("a restored null leaves the queue dropping with the socket still up", async () => {
    // Repair A borrows.
    const borrowedByA = getTransport();
    setTransport(null);

    // Repair B starts while A is still on the wire and captures what it sees.
    const borrowedByB = getTransport();
    expect(borrowedByB).toBeNull(); // <- the trap

    // A settles first and correctly declines to restore (B moved the epoch).
    setTransport(null);
    const epochB = getTransportEpoch();
    expect(getTransportEpoch()).toBe(epochB);

    // B settles and hands back what it captured.
    setTransport(borrowedByB);

    // The socket is fine, but nothing will ever be submitted again.
    expect(getTransport()).toBeNull();
    submitOp({ type: "deleteTable", id: "t1" });
    await tick(MAX_WAIT_MS);
    expect(rpc.calls).toEqual([]);

    // Restoring A's real transport is what recovery looks like.
    setTransport(borrowedByA);
    submitOp({ type: "deleteTable", id: "t2" });
    await tick(MAX_WAIT_MS);
    expect(rpc.calls).toEqual([{ type: "deleteTable", id: "t2" }]);
  });
});
