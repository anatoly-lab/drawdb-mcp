import { describe, expect, it } from "vitest";
import { HANDSHAKE_ADOPT, HANDSHAKE_KEEP, planHandshake } from "../src/sync/handshake";

describe("planHandshake", () => {
  it("keeps the editor's document when the server adopted the offer", () => {
    expect(planHandshake({ mode: "adopted", generation: 1 })).toEqual({
      action: HANDSHAKE_KEEP,
      generation: 1,
    });
  });

  it("ADOPTS on `pull` — the backend is the source of truth", () => {
    // The branch this file exists for. It was a re-push in phase 2, when MCP
    // writes never reached the backend and its copy was incomplete by
    // construction. Now the tools apply their ops to that copy directly —
    // including while no browser is connected — so a freshly-loaded tab's
    // IndexedDB document is the one that may be behind, and the state comes
    // back with the verdict precisely so it can be taken.
    const state = { database: "postgresql", tables: [] };
    expect(planHandshake({ mode: "pull", generation: 9, state })).toEqual({
      action: HANDSHAKE_ADOPT,
      generation: 9,
      state,
    });
  });

  it("refuses a `pull` that carries no state", () => {
    // Treating a missing state as an empty diagram would wipe the editor.
    expect(() => planHandshake({ mode: "pull", generation: 4 })).toThrow("without a state");
    expect(() => planHandshake({ mode: "pull", generation: 4, state: null })).toThrow(
      "without a state",
    );
  });

  it("FAILS LOUD on an unrecognised verdict", () => {
    // Both usable answers are named explicitly, so a third means this client
    // and the server disagree about the protocol. Adopting would replace the
    // user's document on the strength of a message we did not understand;
    // keeping would silently diverge from an authoritative backend. Throwing
    // lands in SyncBridge's "handshake failed" path: no transport, no sync, a
    // console warning — non-destructive, and already handled.
    expect(() => planHandshake({ mode: "something_new", generation: 3 })).toThrow(
      "unrecognised verdict",
    );
  });

  it("refuses a verdict with no usable generation", () => {
    expect(() => planHandshake(null)).toThrow("no generation");
    expect(() => planHandshake({ mode: "adopted" })).toThrow("no generation");
    expect(() => planHandshake({ mode: "adopted", generation: "1" })).toThrow("no generation");
  });

  it("accepts generation 0 (a server that has committed nothing yet)", () => {
    expect(planHandshake({ mode: "adopted", generation: 0 }).generation).toBe(0);
  });
});
