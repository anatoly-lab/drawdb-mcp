import { describe, expect, it, vi } from "vitest";
import { isRemoteOrigin, onRemoteApplied, runAsRemote } from "../src/sync/remoteOrigin";

describe("remoteOrigin", () => {
  it("is not remote by default", () => {
    expect(isRemoteOrigin()).toBe(false);
  });

  it("marks the synchronous body and clears afterwards", () => {
    let seen = null;
    const returned = runAsRemote(() => {
      seen = isRemoteOrigin();
      return "value";
    });
    expect(seen).toBe(true);
    expect(returned).toBe("value");
    expect(isRemoteOrigin()).toBe(false);
  });

  it("stays marked through NESTED scopes", () => {
    const observed = [];
    runAsRemote(() => {
      runAsRemote(() => {
        observed.push(isRemoteOrigin());
      });
      // The inner scope must not clear the outer one.
      observed.push(isRemoteOrigin());
    });
    expect(observed).toEqual([true, true]);
    expect(isRemoteOrigin()).toBe(false);
  });

  it("clears the mark when the body throws, and rethrows", () => {
    const boom = new Error("boom");
    expect(() =>
      runAsRemote(() => {
        throw boom;
      }),
    ).toThrow(boom);
    expect(isRemoteOrigin()).toBe(false);
  });

  it("holds the mark until a returned promise settles", async () => {
    let resolveInner;
    const pending = runAsRemote(() => new Promise((resolve) => (resolveInner = resolve)));
    expect(isRemoteOrigin()).toBe(true);
    resolveInner("done");
    await expect(pending).resolves.toBe("done");
    expect(isRemoteOrigin()).toBe(false);
  });

  it("holds the mark until a returned promise REJECTS", async () => {
    let rejectInner;
    const pending = runAsRemote(() => new Promise((_, reject) => (rejectInner = reject)));
    expect(isRemoteOrigin()).toBe(true);
    rejectInner(new Error("nope"));
    await expect(pending).rejects.toThrow("nope");
    expect(isRemoteOrigin()).toBe(false);
  });

  it("notifies listeners once per OUTERMOST scope", () => {
    const listener = vi.fn();
    const unsubscribe = onRemoteApplied(listener);
    runAsRemote(() => {
      runAsRemote(() => {});
      runAsRemote(() => {});
    });
    expect(listener).toHaveBeenCalledTimes(1);
    runAsRemote(() => {});
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    runAsRemote(() => {});
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
