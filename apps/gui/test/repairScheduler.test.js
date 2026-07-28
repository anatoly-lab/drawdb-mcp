import { describe, expect, it } from "vitest";
import {
  REPAIR_IGNORE,
  REPAIR_RUN,
  REPAIR_SCHEDULE,
  planRepair,
} from "../src/sync/repairScheduler";

const MIN = 2000;
const plan = (state) => planRepair({ minIntervalMs: MIN, ...state });

describe("planRepair", () => {
  it("runs immediately when idle and the floor has elapsed", () => {
    expect(plan({ pending: false, inFlight: false, sinceMs: MIN })).toEqual({
      action: REPAIR_RUN,
    });
    expect(plan({ pending: false, inFlight: false, sinceMs: MIN * 10 })).toEqual({
      action: REPAIR_RUN,
    });
  });

  it("schedules the REMAINDER of the floor when inside the window", () => {
    expect(plan({ pending: false, inFlight: false, sinceMs: 500 })).toEqual({
      action: REPAIR_SCHEDULE,
      delayMs: MIN - 500,
    });
  });

  it("ignores a failure when a trailing repair is already armed", () => {
    // That one reads the authoritative state at fire time, so it covers this
    // failure too — arming a second would just double the work.
    expect(plan({ pending: true, inFlight: false, sinceMs: MIN * 10 })).toEqual({
      action: REPAIR_IGNORE,
    });
    expect(plan({ pending: true, inFlight: true, sinceMs: 0 })).toEqual({
      action: REPAIR_IGNORE,
    });
  });

  describe("never starts a second repair while one is in flight", () => {
    // THE REGRESSION THIS FILE EXISTS FOR. A repair BORROWS the op queue's
    // transport (SyncBridge sets it to null for the duration of the pull). A
    // second repair starting mid-flight would capture `suspended = null` and
    // then restore that null, leaving the tab connected but silently submitting
    // nothing until the next reconnect.

    it("schedules instead of running, even when the floor has long elapsed", () => {
      expect(plan({ pending: false, inFlight: true, sinceMs: MIN * 10 })).toEqual({
        action: REPAIR_SCHEDULE,
        delayMs: MIN,
      });
    });

    it("waits a FULL window, not the remaining floor", () => {
      // The in-flight pull's duration is bounded by a request timeout, not by
      // the coalescing floor, so "time since it started" says nothing about when
      // it will finish. A full window is the cheap way to land after it.
      expect(plan({ pending: false, inFlight: true, sinceMs: MIN - 1 })).toEqual({
        action: REPAIR_SCHEDULE,
        delayMs: MIN,
      });
    });

    it("still refuses at TIMER-FIRE time, which is where the bug lived", () => {
      // The trailing timer re-consults with `pending: false` (it is the pending
      // repair, consuming its own slot). Firing blind instead — the old
      // behaviour — is exactly what let two pulls overlap.
      const atFire = plan({ pending: false, inFlight: true, sinceMs: MIN });
      expect(atFire).toEqual({ action: REPAIR_SCHEDULE, delayMs: MIN });
      expect(atFire.action).not.toBe(REPAIR_RUN);
    });

    it("runs once the in-flight repair has settled", () => {
      expect(plan({ pending: false, inFlight: false, sinceMs: MIN })).toEqual({
        action: REPAIR_RUN,
      });
    });
  });

  it("walks a whole burst without ever overlapping", () => {
    // Five rejections arriving back to back, as an AI batch produces. Exactly
    // one repair starts; everything else is absorbed.
    const state = { pending: false, inFlight: false, sinceMs: MIN * 10 };
    const actions = [];
    for (let i = 0; i < 5; i += 1) {
      const verdict = plan(state);
      actions.push(verdict.action);
      if (verdict.action === REPAIR_RUN) {
        state.inFlight = true;
        state.sinceMs = 0;
      } else if (verdict.action === REPAIR_SCHEDULE) {
        state.pending = true;
      }
    }
    expect(actions).toEqual([
      REPAIR_RUN,
      REPAIR_SCHEDULE,
      REPAIR_IGNORE,
      REPAIR_IGNORE,
      REPAIR_IGNORE,
    ]);
  });
});
