// `generation` + `hasSession` + `openSession` — the handshake the GUI runs on
// connect, and the commit counter every synced client leans on.
//
// The properties pinned here are the ones a wrong implementation loses
// silently: a generation that moves on a FAILED save (clients would think they
// were up to date), a `hasSession` derived from diagram emptiness (an empty
// diagram is still somebody's), and an `openSession` that reads the session
// flag outside the queue (two connects both adopt, the first is lost).

import { describe, expect, it } from "vitest";
import { createEmptyState, DB } from "@drawdb-mcp/diagram-core";
import type { DrawDBTable } from "@drawdb-mcp/diagram-core";

import {
  deferred,
  expectPending,
  FakeStore,
  makeService,
  seqIds,
  stateWith,
  table,
} from "./helpers";

/** A minimal, VALID state payload — what a GUI would offer on connect. */
function offer(overrides: Partial<ReturnType<typeof createEmptyState>> = {}) {
  return { ...createEmptyState(DB.POSTGRES), ...overrides };
}

describe("generation", () => {
  it("starts at 0 on a fresh service", async () => {
    const service = await makeService(new FakeStore());
    expect(service.getGeneration()).toBe(0);
  });

  it("stays 0 after restoring a snapshot (a restore commits nothing)", async () => {
    const persisted = stateWith({ tables: [table("t1")] });
    const service = await makeService(new FakeStore({}, persisted));
    expect(service.getGeneration()).toBe(0);
  });

  it("rises by exactly one per applied op", async () => {
    const service = await makeService(new FakeStore(), seqIds());

    expect((await service.applyWithMeta({ type: "addTable", data: null })).generation).toBe(1);
    expect((await service.applyWithMeta({ type: "addArea", data: null })).generation).toBe(2);
    expect(service.getGeneration()).toBe(2);
  });

  it("rises on replaceState too", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await service.apply({ type: "addTable", data: null });
    await service.replaceState(offer());

    expect(service.getGeneration()).toBe(2);
  });

  it("does NOT move when the store rejects the save", async () => {
    // The counter counts states that EXIST. A failed save commits nothing, so
    // a client holding generation N must still be able to trust N.
    const store = new FakeStore({
      onSave: (_state, i) => {
        if (i === 1) throw new Error("disk full");
      },
    });
    const service = await makeService(store, seqIds());

    await service.apply({ type: "addTable", data: null });
    expect(service.getGeneration()).toBe(1);

    await expect(service.apply({ type: "addTable", data: null })).rejects.toThrow("disk full");
    expect(service.getGeneration()).toBe(1);
    expect(service.getState().tables).toHaveLength(1);
  });

  it("reports the op's OWN commit number, not the counter at await-time", async () => {
    // Three concurrent ops: each promise must carry the generation its own
    // commit produced (1, 2, 3), never the final value.
    const service = await makeService(new FakeStore(), seqIds());
    const outcomes = await Promise.all([
      service.applyWithMeta({ type: "addTable", data: null }),
      service.applyWithMeta({ type: "addTable", data: null }),
      service.applyWithMeta({ type: "addTable", data: null }),
    ]);

    expect(outcomes.map((o) => o.generation)).toEqual([1, 2, 3]);
  });
});

describe("apply / applyWithMeta", () => {
  it("apply() returns exactly what applyWithMeta's `result` carries", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    const viaApply = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;
    const viaMeta = await service.applyWithMeta({ type: "addTable", data: null });

    expect(viaApply.id).toBe("id1");
    expect(viaMeta.result.id).toBe("id3");
    expect(service.getState().tables.at(-1)).toBe(viaMeta.result);
  });

  it("keeps arrival ordering when apply() delegates", async () => {
    // `apply` must enqueue SYNCHRONOUSLY through its delegate, or a caller
    // that fires apply-then-apply could see them commit out of order.
    const service = await makeService(new FakeStore(), seqIds());
    const [first] = await Promise.all([
      service.apply({ type: "addTable", data: null }) as Promise<DrawDBTable>,
      service.apply({ type: "updateTable", id: "id1", updates: { name: "users" } }),
    ]);

    expect(first.id).toBe("id1");
    expect(service.getState().tables[0]?.name).toBe("users");
  });
});

describe("hasSession", () => {
  it("is false on a fresh service with an empty store", async () => {
    const service = await makeService(new FakeStore());
    expect(service.hasSessionState()).toBe(false);
  });

  it("is true after a restore found a snapshot", async () => {
    const service = await makeService(new FakeStore({}, stateWith({ tables: [table("t1")] })));
    expect(service.hasSessionState()).toBe(true);
  });

  it("is true after restoring an EMPTY snapshot (never derived from emptiness)", async () => {
    // The whole reason the flag is explicit: an empty diagram is still
    // somebody's, and the next openSession must not overwrite it.
    const service = await makeService(new FakeStore({}, createEmptyState()));
    expect(service.hasSessionState()).toBe(true);
  });

  it("becomes true after the first applied op", async () => {
    const service = await makeService(new FakeStore(), seqIds());
    await service.apply({ type: "addTable", data: null });
    expect(service.hasSessionState()).toBe(true);
  });

  it("becomes true after replaceState", async () => {
    const service = await makeService(new FakeStore());
    await service.replaceState(offer());
    expect(service.hasSessionState()).toBe(true);
  });

  it("stays false when the very first save rejects", async () => {
    const store = new FakeStore({
      onSave: () => {
        throw new Error("disk full");
      },
    });
    const service = await makeService(store, seqIds());

    await expect(service.apply({ type: "addTable", data: null })).rejects.toThrow("disk full");
    expect(service.hasSessionState()).toBe(false);
  });
});

describe("openSession: adopt", () => {
  it("adopts the candidate when no session is held", async () => {
    const store = new FakeStore();
    const service = await makeService(store);

    const outcome = await service.openSession(offer({ tables: [table("t1")] }));

    expect(outcome).toEqual({ mode: "adopted", generation: 1 });
    expect(service.getState().tables.map((t) => t.id)).toEqual(["t1"]);
    expect(service.getState().database).toBe(DB.POSTGRES);
    expect(service.hasSessionState()).toBe(true);
    // Adoption is a real commit: it persisted.
    expect(store.saves).toHaveLength(1);
    expect(store.snapshot).toBe(service.getState());
  });

  it("DEEP-CLONES the adopted candidate", async () => {
    const service = await makeService(new FakeStore());
    const candidate = offer({ tables: [table("t1", { name: "before" })] });

    await service.openSession(candidate);
    // The caller kept its reference and mutates it afterwards. Without the
    // clone this would be editing committed state from outside the queue.
    candidate.tables[0]!.name = "after";
    candidate.tables.push(table("sneaked"));

    expect(service.getState().tables).toHaveLength(1);
    expect(service.getState().tables[0]?.name).toBe("before");
  });

  it("rejects a malformed candidate BEFORE queueing anything", async () => {
    const store = new FakeStore();
    const service = await makeService(store);

    await expect(service.openSession({ database: 42 })).rejects.toThrow(/Invalid diagram state/);
    // Eager validation: no queue slot taken, no save attempted, no session.
    expect(store.entered).toBe(0);
    expect(service.hasSessionState()).toBe(false);
    expect(service.getGeneration()).toBe(0);
  });
});

describe("openSession: pull", () => {
  it("returns the authoritative state and writes NOTHING when a session exists", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    await service.apply({ type: "addTable", data: null });
    const savesBefore = store.entered;

    const outcome = await service.openSession(offer({ tables: [table("client_only")] }));

    expect(outcome.mode).toBe("pull");
    expect(outcome.generation).toBe(1);
    expect(outcome).toMatchObject({ state: service.getState() });
    // The offer was discarded: state untouched, store untouched, no bump.
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id1"]);
    expect(store.entered).toBe(savesBefore);
    expect(service.getGeneration()).toBe(1);
  });

  it("pulls after a restore, without the restore ever having committed", async () => {
    const persisted = stateWith({ tables: [table("restored")] });
    const store = new FakeStore({}, persisted);
    const service = await makeService(store);

    const outcome = await service.openSession(offer({ tables: [table("client_only")] }));

    expect(outcome).toEqual({ mode: "pull", generation: 0, state: persisted });
    expect(store.entered).toBe(0);
  });

  it("makes a SECOND openSession pull what the first adopted", async () => {
    const service = await makeService(new FakeStore());

    const first = await service.openSession(offer({ tables: [table("from_tab_1")] }));
    const second = await service.openSession(offer({ tables: [table("from_tab_2")] }));

    expect(first.mode).toBe("adopted");
    expect(second.mode).toBe("pull");
    expect(service.getState().tables.map((t) => t.id)).toEqual(["from_tab_1"]);
  });
});

describe("openSession: queueing", () => {
  it("sees the session established by an apply it queued behind", async () => {
    // The session read MUST be inside the queue. With it read eagerly, this
    // openSession would observe the pre-apply "no session" and adopt,
    // discarding the table the stalled op is committing.
    const gate = deferred();
    const store = new FakeStore({ onSave: (_s, i) => (i === 0 ? gate.promise : undefined) });
    const service = await makeService(store, seqIds());

    const applying = service.apply({ type: "addTable", data: null });
    await store.enteredGate(0); // the apply is parked INSIDE its save

    const opening = service.openSession(offer({ tables: [table("client_only")] }));
    await expectPending(opening, "openSession queued behind the stalled apply");

    gate.resolve();
    await applying;
    const outcome = await opening;

    expect(outcome.mode).toBe("pull");
    expect(service.getState().tables.map((t) => t.id)).toEqual(["id1"]);
  });

  it("lets exactly one of two concurrent openSessions adopt", async () => {
    const service = await makeService(new FakeStore());

    const outcomes = await Promise.all([
      service.openSession(offer({ tables: [table("a")] })),
      service.openSession(offer({ tables: [table("b")] })),
    ]);

    expect(outcomes.map((o) => o.mode)).toEqual(["adopted", "pull"]);
    expect(service.getState().tables.map((t) => t.id)).toEqual(["a"]);
    expect(service.getGeneration()).toBe(1);
  });
});
