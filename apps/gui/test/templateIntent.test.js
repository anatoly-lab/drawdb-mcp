import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SYNC_CONNECTING,
  SYNC_DISCONNECTED,
  SYNC_KICKED,
  SYNC_STANDALONE,
  SYNC_SYNCED,
} from "../src/sync/syncStatus";
import {
  ANNOUNCE_AFTER_MS,
  INTENT_DROP_TIMEOUT,
  INTENT_DROP_UNSYNCED,
  INTENT_GRACE_MS,
  INTENT_MAX_AGE_MS,
  INTENT_NONE,
  INTENT_RUN,
  INTENT_WAIT,
  TEMPLATE_INTENT_EDIT,
  TEMPLATE_INTENT_FORK,
  clearTemplateIntent,
  hasPendingTemplateIntent,
  initialTemplateIntentState,
  isTerminalIntentAction,
  peekTemplateIntent,
  planTemplateIntent,
  requestTemplateIntent,
  stepTemplateIntent,
} from "../src/sync/templateIntent";

const intent = { kind: TEMPLATE_INTENT_FORK, templateId: 3 };

const plan = (overrides) =>
  planTemplateIntent({
    intent,
    status: SYNC_CONNECTING,
    documentLoaded: false,
    waitedMs: 0,
    ...overrides,
  });

describe("planTemplateIntent", () => {
  it("does nothing without an intent", () => {
    expect(plan({ intent: null, status: SYNC_SYNCED, documentLoaded: true })).toBe(INTENT_NONE);
    expect(plan({ intent: undefined, status: SYNC_STANDALONE, documentLoaded: true })).toBe(
      INTENT_NONE,
    );
  });

  it("runs once the tab is synced and the boot load has settled", () => {
    expect(plan({ status: SYNC_SYNCED, documentLoaded: true })).toBe(INTENT_RUN);
  });

  it("runs in standalone mode as soon as the boot load has settled", () => {
    expect(plan({ status: SYNC_STANDALONE, documentLoaded: true })).toBe(INTENT_RUN);
  });

  // THE ORDERING THIS EXISTS FOR: the editor's own load writes the contexts
  // through the raw setters, so a swap that lands mid-load is half overwritten
  // by it. Standalone has no handshake to imply the wait, so it must be stated.
  it("waits for the boot load even when the tab is already editable", () => {
    expect(plan({ status: SYNC_STANDALONE, documentLoaded: false })).toBe(INTENT_WAIT);
    expect(plan({ status: SYNC_SYNCED, documentLoaded: false })).toBe(INTENT_WAIT);
  });

  // An open socket is not a synced tab: until the handshake finishes the
  // document may still be replaced by the backend's, and no op can be submitted.
  it("waits while the handshake is still in flight", () => {
    expect(plan({ status: SYNC_CONNECTING, documentLoaded: true })).toBe(INTENT_WAIT);
  });

  it("drops immediately when the tab was kicked - that status is terminal", () => {
    expect(plan({ status: SYNC_KICKED, documentLoaded: true })).toBe(INTENT_DROP_UNSYNCED);
    expect(plan({ status: SYNC_KICKED, documentLoaded: false })).toBe(INTENT_DROP_UNSYNCED);
  });

  // A tab that HAD a session and lost it faces an unbounded reconnect; holding
  // the request open across it would fire the swap long after the user moved on.
  it("drops immediately once a live connection has dropped", () => {
    expect(plan({ status: SYNC_DISCONNECTED, documentLoaded: true })).toBe(INTENT_DROP_UNSYNCED);
  });

  // The two drops are DISTINCT because the message the user gets differs: a
  // timeout is not a connection problem.
  it("distinguishes the timeout drop from the unsynced one", () => {
    expect(plan({ status: SYNC_CONNECTING, documentLoaded: true, waitedMs: INTENT_GRACE_MS })).toBe(
      INTENT_DROP_TIMEOUT,
    );
    expect(
      plan({ status: SYNC_CONNECTING, documentLoaded: true, waitedMs: INTENT_GRACE_MS - 1 }),
    ).toBe(INTENT_WAIT);
  });

  // The deadline must never beat a tab that IS ready: the point is to bound
  // waiting, not to refuse a swap that has become legal.
  it("still runs at the deadline when the tab is ready", () => {
    expect(
      plan({ status: SYNC_SYNCED, documentLoaded: true, waitedMs: INTENT_GRACE_MS * 10 }),
    ).toBe(INTENT_RUN);
  });

  it("honours an explicit grace window", () => {
    expect(plan({ waitedMs: 50, graceMs: 100 })).toBe(INTENT_WAIT);
    expect(plan({ waitedMs: 100, graceMs: 100 })).toBe(INTENT_DROP_TIMEOUT);
  });

  // A status this module has never heard of is not editable, so the intent
  // waits and then expires - it never runs against an unknown gate.
  it("never runs on an unrecognised status", () => {
    expect(plan({ status: "something-new", documentLoaded: true })).toBe(INTENT_WAIT);
    expect(plan({ status: "something-new", documentLoaded: true, waitedMs: INTENT_GRACE_MS })).toBe(
      INTENT_DROP_TIMEOUT,
    );
  });

  it("classifies exactly the three verdicts that end the intent", () => {
    expect(isTerminalIntentAction(INTENT_RUN)).toBe(true);
    expect(isTerminalIntentAction(INTENT_DROP_UNSYNCED)).toBe(true);
    expect(isTerminalIntentAction(INTENT_DROP_TIMEOUT)).toBe(true);
    expect(isTerminalIntentAction(INTENT_WAIT)).toBe(false);
    expect(isTerminalIntentAction(INTENT_NONE)).toBe(false);
  });
});

/**
 * The SEQUENCING, driven the way the component drives it: one step per input
 * change, state carried forward.
 */
describe("stepTemplateIntent", () => {
  /** Run a list of input overrides from a fresh state. */
  const drive = (steps) => {
    let state = initialTemplateIntentState();
    const actions = [];
    const announces = [];
    const wakeAts = [];
    for (const step of steps) {
      const result = stepTemplateIntent(state, {
        intent,
        now: 1000,
        documentLoaded: false,
        status: SYNC_CONNECTING,
        ...step,
      });
      state = result.state;
      actions.push(result.action);
      announces.push(result.announce);
      wakeAts.push(result.wakeAt);
    }
    return { actions, announces, wakeAts, state };
  };

  it("does nothing at all while there is no note", () => {
    const { actions, announces } = drive([{ intent: null }, { intent: undefined }]);
    expect(actions).toEqual([INTENT_NONE, INTENT_NONE]);
    expect(announces).toEqual([false, false]);
  });

  // THE ORDINARY BOOT: waits (socket connecting, document still loading), then
  // exactly one RUN when both are satisfied.
  it("waits, then runs exactly once when the tab becomes ready", () => {
    const { actions } = drive([
      { now: 1000 },
      { now: 1200, documentLoaded: true },
      { now: 1400, documentLoaded: true, status: SYNC_SYNCED },
    ]);
    expect(actions).toEqual([INTENT_WAIT, INTENT_WAIT, INTENT_RUN]);
  });

  // A reconnect flaps the status. Nothing may follow the RUN - a second one
  // would fork the template twice, and a DROP would toast over a swap that
  // already happened.
  it("emits nothing further once it has run, however the status flaps", () => {
    const { actions } = drive([
      { now: 1000, documentLoaded: true, status: SYNC_SYNCED },
      { now: 1100, documentLoaded: true, status: SYNC_DISCONNECTED },
      { now: 1200, documentLoaded: true, status: SYNC_CONNECTING },
      { now: 1300, documentLoaded: true, status: SYNC_SYNCED },
      { now: 1400, documentLoaded: true, status: SYNC_KICKED },
    ]);
    expect(actions).toEqual([INTENT_RUN, INTENT_NONE, INTENT_NONE, INTENT_NONE, INTENT_NONE]);
  });

  it("emits nothing further after a drop either", () => {
    const { actions } = drive([
      { now: 1000, status: SYNC_KICKED },
      { now: 1100, documentLoaded: true, status: SYNC_SYNCED },
    ]);
    expect(actions).toEqual([INTENT_DROP_UNSYNCED, INTENT_NONE]);
  });

  // The clock starts when the note is FIRST SEEN, not when the component
  // mounted: a note that shows up late still gets its whole grace window.
  it("measures the grace window from the first step that saw the note", () => {
    let state = initialTemplateIntentState();
    // Two passes with no note at all, long before the eventual deadline.
    for (const now of [1000, 2000]) {
      state = stepTemplateIntent(state, {
        intent: null,
        status: SYNC_CONNECTING,
        documentLoaded: false,
        now,
      }).state;
    }
    const first = stepTemplateIntent(state, {
      intent,
      status: SYNC_CONNECTING,
      documentLoaded: false,
      now: 3000,
    });
    expect(first.action).toBe(INTENT_WAIT);
    expect(first.state.seenAt).toBe(3000);

    const justBefore = stepTemplateIntent(first.state, {
      intent,
      status: SYNC_CONNECTING,
      documentLoaded: false,
      now: 3000 + INTENT_GRACE_MS - 1,
    });
    expect(justBefore.action).toBe(INTENT_WAIT);

    const atDeadline = stepTemplateIntent(justBefore.state, {
      intent,
      status: SYNC_CONNECTING,
      documentLoaded: false,
      now: 3000 + INTENT_GRACE_MS,
    });
    expect(atDeadline.action).toBe(INTENT_DROP_TIMEOUT);
  });

  // The notice is emitted from an effect that re-runs on every status change.
  it("announces the wait once and only once", () => {
    const { announces, actions } = drive([
      { now: 1000 },
      { now: 1000 + ANNOUNCE_AFTER_MS },
      { now: 1000 + ANNOUNCE_AFTER_MS + 100 },
      { now: 2000 + ANNOUNCE_AFTER_MS, documentLoaded: true, status: SYNC_SYNCED },
    ]);
    expect(announces).toEqual([false, true, false, false]);
    expect(actions).toEqual([INTENT_WAIT, INTENT_WAIT, INTENT_WAIT, INTENT_RUN]);
  });

  // THE POINT OF THE DELAY: a tab that is ready (or nearly) opens the template
  // before a notice about opening it would be useful, and announcing then puts a
  // toast on screen AFTER the thing it announces.
  it("says nothing about a wait shorter than the announcement threshold", () => {
    const { announces, actions } = drive([
      { now: 1000 },
      { now: 1000 + ANNOUNCE_AFTER_MS - 1 },
      { now: 1000 + ANNOUNCE_AFTER_MS - 1, documentLoaded: true, status: SYNC_SYNCED },
    ]);
    expect(announces).toEqual([false, false, false]);
    expect(actions).toEqual([INTENT_WAIT, INTENT_WAIT, INTENT_RUN]);
  });

  it("honours an explicit announcement threshold", () => {
    let state = initialTemplateIntentState();
    const step = (now) => {
      const result = stepTemplateIntent(state, {
        intent,
        status: SYNC_CONNECTING,
        documentLoaded: false,
        now,
        announceAfterMs: 5000,
      });
      state = result.state;
      return result;
    };
    expect(step(1000).announce).toBe(false);
    expect(step(1000 + ANNOUNCE_AFTER_MS).announce).toBe(false);
    expect(step(5999).announce).toBe(false);
    expect(step(6000).announce).toBe(true);
    expect(step(6001).announce).toBe(false);
  });

  // The two clock-only deadlines, in the order they can fire. Everything else
  // that changes the verdict re-steps the reducer on its own, so this is the
  // whole of what the consumer needs a timer for.
  it("reports when to look again: the announcement first, then the deadline", () => {
    const { wakeAts } = drive([
      { now: 1000 },
      { now: 1000 + ANNOUNCE_AFTER_MS },
      { now: 1000 + ANNOUNCE_AFTER_MS + 1 },
    ]);
    expect(wakeAts).toEqual([
      1000 + ANNOUNCE_AFTER_MS,
      1000 + INTENT_GRACE_MS,
      1000 + INTENT_GRACE_MS,
    ]);
  });

  // A grace window shorter than the announcement threshold must not push the
  // wake-up past the deadline - the intent would then sit there un-dropped.
  it("never wakes later than the deadline", () => {
    const { wakeAts } = drive([{ now: 1000, graceMs: 100 }]);
    expect(wakeAts).toEqual([1100]);
  });

  it("has no wake-up to report once the verdict is terminal", () => {
    expect(drive([{ documentLoaded: true, status: SYNC_SYNCED }]).wakeAts).toEqual([null]);
    expect(drive([{ status: SYNC_KICKED }]).wakeAts).toEqual([null]);
    expect(drive([{ intent: null }]).wakeAts).toEqual([null]);
  });

  it("never announces when the very first verdict is terminal", () => {
    expect(drive([{ documentLoaded: true, status: SYNC_SYNCED }]).announces).toEqual([false]);
    expect(drive([{ status: SYNC_KICKED }]).announces).toEqual([false]);
  });

  it("does not mutate the state it is given", () => {
    const start = initialTemplateIntentState();
    stepTemplateIntent(start, {
      intent,
      status: SYNC_SYNCED,
      documentLoaded: true,
      now: 1000,
    });
    expect(start).toEqual({ seenAt: null, announced: false, done: false });
  });
});

/** The storage half, with a fake `sessionStorage` underneath. */
describe("requestTemplateIntent / peekTemplateIntent / clearTemplateIntent", () => {
  let store;

  const install = (impl) => {
    Object.defineProperty(globalThis, "sessionStorage", {
      value: impl,
      configurable: true,
      writable: true,
    });
  };

  beforeEach(() => {
    const map = new Map();
    store = {
      map,
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
    };
    install(store);
  });

  afterEach(() => {
    delete globalThis.sessionStorage;
    vi.useRealTimers();
  });

  it("round-trips both kinds", () => {
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 })).toBe(true);
    expect(peekTemplateIntent()).toEqual({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });

    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_EDIT, templateId: 12 })).toBe(true);
    expect(peekTemplateIntent()).toEqual({ kind: TEMPLATE_INTENT_EDIT, templateId: 12 });
  });

  // READING IS NOT CONSUMING. The consumer peeks on every pass while it waits
  // for the handshake, and a reload inside that window must still find the note.
  it("does not consume the note on read", () => {
    requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });
    expect(peekTemplateIntent()).not.toBeNull();
    expect(peekTemplateIntent()).not.toBeNull();
    expect(hasPendingTemplateIntent()).toBe(true);
  });

  // EXACTLY ONCE happens at the TERMINAL verdict: the consumer clears the note
  // as it runs or drops it, and nothing can replay it after that.
  it("is consumed by the explicit clear, and only then", () => {
    requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });
    clearTemplateIntent();
    expect(peekTemplateIntent()).toBeNull();
    expect(hasPendingTemplateIntent()).toBe(false);
    expect(store.map.size).toBe(0);
  });

  it("keeps only the last request", () => {
    requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });
    requestTemplateIntent({ kind: TEMPLATE_INTENT_EDIT, templateId: 4 });
    expect(peekTemplateIntent()).toEqual({ kind: TEMPLATE_INTENT_EDIT, templateId: 4 });
  });

  it("refuses to record an unusable request", () => {
    expect(requestTemplateIntent({ kind: "nonsense", templateId: 3 })).toBe(false);
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 0 })).toBe(false);
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: -1 })).toBe(false);
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 1.5 })).toBe(false);
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: "3" })).toBe(false);
    expect(store.map.size).toBe(0);
  });

  it("reports storage that refuses to write, rather than navigating on a lie", () => {
    install({
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    });
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 })).toBe(false);
  });

  it("survives storage that throws on mere access", () => {
    Object.defineProperty(globalThis, "sessionStorage", {
      get() {
        throw new Error("blocked");
      },
      configurable: true,
    });
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 })).toBe(false);
    expect(peekTemplateIntent()).toBeNull();
    expect(hasPendingTemplateIntent()).toBe(false);
    // Must not throw either.
    clearTemplateIntent();
  });

  it("has no intent when storage is unavailable at all", () => {
    delete globalThis.sessionStorage;
    expect(peekTemplateIntent()).toBeNull();
    expect(requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 })).toBe(false);
  });

  // A user who clicks fork and then browses to /docs leaves the note behind;
  // without the age check it would fire whenever they next open the editor.
  it("discards a stale note, and removes it", () => {
    vi.useFakeTimers();
    requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });
    vi.advanceTimersByTime(INTENT_MAX_AGE_MS + 1);
    expect(peekTemplateIntent()).toBeNull();
    expect(store.map.size).toBe(0);
  });

  it("keeps a note that is still inside its lifetime", () => {
    vi.useFakeTimers();
    requestTemplateIntent({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });
    vi.advanceTimersByTime(INTENT_MAX_AGE_MS - 1);
    expect(peekTemplateIntent()).toEqual({ kind: TEMPLATE_INTENT_FORK, templateId: 3 });
  });

  // Anything this code did not write is unusable - and REMOVED, so a malformed
  // value cannot keep `hasPendingTemplateIntent` claiming a pending request.
  it("drops junk, and clears it", () => {
    for (const raw of [
      "not json",
      "null",
      '"a string"',
      "{}",
      '{"kind":"fork"}',
      '{"kind":"fork","templateId":3}',
      '{"kind":"fork","templateId":3,"at":"yesterday"}',
      `{"kind":"fork","templateId":3,"at":${Date.now() + 60_000}}`,
      `{"kind":"nope","templateId":3,"at":${Date.now()}}`,
      `{"kind":"fork","templateId":0,"at":${Date.now()}}`,
    ]) {
      store.map.set("drawdb.templateIntent", raw);
      expect(peekTemplateIntent(), raw).toBeNull();
      expect(store.map.size, raw).toBe(0);
    }
  });
});
