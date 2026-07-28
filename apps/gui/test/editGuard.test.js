import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canEdit,
  getSyncStatus,
  guardMutations,
  runUnguarded,
  setSyncStatus,
  subscribeSyncStatus,
} from "../src/sync/editGuard";
import { runAsRemote } from "../src/sync/remoteOrigin";
import {
  SYNC_CONNECTING,
  SYNC_DISCONNECTED,
  SYNC_KICKED,
  SYNC_STANDALONE,
  SYNC_SYNCED,
} from "../src/sync/syncStatus";

// Pinned rather than reset: `resetSyncStatus()` returns to the ENV-derived
// boot status, and a developer's `.env` (which does set
// VITE_REMOTE_CONTROL_ENABLED) would otherwise decide what these tests start
// from. The boot status has its own describe below, with the env stubbed.
afterEach(() => setSyncStatus(SYNC_STANDALONE));

describe("the boot status", () => {
  // A freshly imported module, so the env read at module load is observed.
  const bootWith = async (enabled) => {
    vi.resetModules();
    vi.stubEnv("VITE_REMOTE_CONTROL_ENABLED", enabled);
    try {
      return await import("../src/sync/editGuard");
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it("is standalone - and editable - when remote control is off", async () => {
    const guard = await bootWith(undefined);
    expect(guard.getSyncStatus()).toBe(SYNC_STANDALONE);
    expect(guard.canEdit()).toBe(true);
  });

  // The gate must be SHUT from the first render, not opened by default and
  // closed later by something mounting.
  it("is connecting - and read-only - when remote control is on", async () => {
    const guard = await bootWith("true");
    expect(guard.getSyncStatus()).toBe(SYNC_CONNECTING);
    expect(guard.canEdit()).toBe(false);
  });

  it("returns to the boot status on reset", async () => {
    const guard = await bootWith("true");
    guard.setSyncStatus(SYNC_SYNCED);
    guard.resetSyncStatus();
    expect(guard.getSyncStatus()).toBe(SYNC_CONNECTING);
  });
});

describe("canEdit", () => {
  it("is false in every out-of-sync status", () => {
    for (const status of [SYNC_CONNECTING, SYNC_DISCONNECTED, SYNC_KICKED]) {
      setSyncStatus(status);
      expect(canEdit()).toBe(false);
    }
  });

  it("is true when synced", () => {
    setSyncStatus(SYNC_SYNCED);
    expect(canEdit()).toBe(true);
  });

  // The bypass that matters most: a server->client push, the handshake's
  // adoption and the repair pull all land in the guarded context functions,
  // and "read-only" means the USER cannot edit - not the backend.
  it("is true for a remote-originated write even while out of sync", () => {
    setSyncStatus(SYNC_DISCONNECTED);
    expect(runAsRemote(() => canEdit())).toBe(true);
    expect(canEdit()).toBe(false);
  });

  it("is true inside runUnguarded, and shut again afterwards", () => {
    setSyncStatus(SYNC_CONNECTING);
    expect(runUnguarded(() => canEdit())).toBe(true);
    expect(canEdit()).toBe(false);
  });

  it("keeps the bypass across NESTED runUnguarded scopes", () => {
    setSyncStatus(SYNC_CONNECTING);
    const seen = [];
    runUnguarded(() => {
      runUnguarded(() => seen.push(canEdit()));
      seen.push(canEdit());
    });
    expect(seen).toEqual([true, true]);
    expect(canEdit()).toBe(false);
  });

  it("closes the bypass when runUnguarded throws, and rethrows", () => {
    setSyncStatus(SYNC_CONNECTING);
    const boom = new Error("boom");
    expect(() =>
      runUnguarded(() => {
        throw boom;
      }),
    ).toThrow(boom);
    expect(canEdit()).toBe(false);
  });

  it("holds the bypass until an async runUnguarded body settles", async () => {
    setSyncStatus(SYNC_CONNECTING);
    let inside = null;
    const promise = runUnguarded(async () => {
      await Promise.resolve();
      inside = canEdit();
    });
    expect(canEdit()).toBe(true);
    await promise;
    expect(inside).toBe(true);
    expect(canEdit()).toBe(false);
  });
});

describe("subscribeSyncStatus", () => {
  it("notifies on change, never on a repeat, and stops after unsubscribe", () => {
    setSyncStatus(SYNC_STANDALONE);
    const listener = vi.fn();
    const off = subscribeSyncStatus(listener);
    setSyncStatus(SYNC_CONNECTING);
    setSyncStatus(SYNC_CONNECTING);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    setSyncStatus(SYNC_SYNCED);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  // `useSyncStatus` renders from this subscription, so a reset that changed
  // the status without notifying would leave the banner and every
  // `layout.readOnly` affordance showing the torn-down session's state.
  it("notifies when resetSyncStatus actually changes the status", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_REMOTE_CONTROL_ENABLED", "true");
    const guard = await import("../src/sync/editGuard");
    vi.unstubAllEnvs();

    const listener = vi.fn();
    guard.subscribeSyncStatus(listener);
    guard.setSyncStatus(SYNC_SYNCED);
    expect(listener).toHaveBeenCalledTimes(1);
    guard.resetSyncStatus();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(guard.getSyncStatus()).toBe(SYNC_CONNECTING);
    // Already at the boot status: no second notification.
    guard.resetSyncStatus();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("guardMutations", () => {
  const makeValue = () => ({
    tables: ["t"],
    addTable: vi.fn(() => "added"),
    setTables: vi.fn(),
    tablesCount: 1,
  });

  it("leaves non-mutating members untouched", () => {
    const value = makeValue();
    const guarded = guardMutations(value, ["addTable", "setTables"]);
    expect(guarded.tables).toBe(value.tables);
    expect(guarded.tablesCount).toBe(1);
  });

  it("passes calls through, with arguments and return value, when editable", () => {
    setSyncStatus(SYNC_SYNCED);
    const value = makeValue();
    const guarded = guardMutations(value, ["addTable", "setTables"]);
    expect(guarded.addTable("a", false)).toBe("added");
    expect(value.addTable).toHaveBeenCalledWith("a", false);
  });

  it("SILENTLY no-ops - never throws - while read-only", () => {
    setSyncStatus(SYNC_DISCONNECTED);
    const value = makeValue();
    const guarded = guardMutations(value, ["addTable", "setTables"]);
    expect(guarded.addTable("a")).toBeUndefined();
    guarded.setTables([]);
    expect(value.addTable).not.toHaveBeenCalled();
    expect(value.setTables).not.toHaveBeenCalled();
  });

  it("still lets the backend write while read-only", () => {
    setSyncStatus(SYNC_KICKED);
    const value = makeValue();
    const guarded = guardMutations(value, ["addTable"]);
    runAsRemote(() => guarded.addTable("from-mcp"));
    expect(value.addTable).toHaveBeenCalledWith("from-mcp");
  });

  it("still lets the document load write while read-only", () => {
    setSyncStatus(SYNC_CONNECTING);
    const value = makeValue();
    const guarded = guardMutations(value, ["setTables"]);
    runUnguarded(() => guarded.setTables(["loaded"]));
    expect(value.setTables).toHaveBeenCalledWith(["loaded"]);
  });

  // Standalone drawdb must behave exactly as before: no guard is ever shut.
  it("never blocks anything in standalone", () => {
    setSyncStatus(SYNC_STANDALONE);
    const value = makeValue();
    const guarded = guardMutations(value, ["addTable", "setTables"]);
    expect(getSyncStatus()).toBe(SYNC_STANDALONE);
    guarded.addTable("a");
    guarded.setTables([]);
    expect(value.addTable).toHaveBeenCalledTimes(1);
    expect(value.setTables).toHaveBeenCalledTimes(1);
  });

  // Consumers put these functions in dependency arrays (`Workspace`'s `load`
  // lists the raw setters; `Note.jsx` has an effect keyed on `updateNote`), so
  // a wrapper minted per render would re-run the document load every render.
  it("returns the SAME wrapper for the same underlying function", () => {
    const value = makeValue();
    const first = guardMutations(value, ["addTable"]);
    const second = guardMutations({ ...value }, ["addTable"]);
    expect(second.addTable).toBe(first.addTable);
  });

  it("gives a DIFFERENT wrapper to a different underlying function", () => {
    const first = guardMutations(makeValue(), ["addTable"]);
    const second = guardMutations(makeValue(), ["addTable"]);
    expect(second.addTable).not.toBe(first.addTable);
  });

  // A typo in a provider's MUTATIONS list must not take the editor's render
  // down with it - `WeakMap.set(undefined, ...)` throws.
  it("tolerates a key that names nothing callable, loudly", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const value = { ...makeValue(), tablesCount: 1 };
    const guarded = guardMutations(value, ["addTable", "nope", "tablesCount"]);
    expect(guarded.nope).toBeUndefined();
    // Untouched, not replaced by a wrapper.
    expect(guarded.tablesCount).toBe(1);
    expect(guarded.addTable).toBeTypeOf("function");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0][0]).toContain('"nope"');
    expect(spy.mock.calls[1][0]).toContain('"tablesCount"');
    spy.mockRestore();
  });

  it("reads the status at CALL time, not at wrap time", () => {
    setSyncStatus(SYNC_SYNCED);
    const value = makeValue();
    const guarded = guardMutations(value, ["addTable"]);
    setSyncStatus(SYNC_DISCONNECTED);
    guarded.addTable("a");
    expect(value.addTable).not.toHaveBeenCalled();
  });
});
