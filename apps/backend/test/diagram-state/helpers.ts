import { createEmptyState } from "@drawdb-mcp/diagram-core";
import type { DiagramState, DrawDBField, DrawDBTable } from "@drawdb-mcp/diagram-core";

import { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import type { DiagramStateStore } from "../../src/diagram-state/diagram-state.store";

/**
 * Hooks a test can graft onto {@link FakeStore}. `callIndex` is 0-based and
 * increments the moment `save` is ENTERED, which is what the serialisation
 * tests assert on.
 */
export interface FakeStoreHooks {
  onSave?: (state: DiagramState, callIndex: number) => Promise<void> | void;
  onLoad?: () => Promise<DiagramState | null> | DiagramState | null;
}

/**
 * A {@link DiagramStateStore} that records everything and can be stalled.
 *
 * `enteredGate(n)` is why no POSITIVE wait in the queue tests is timer-based (expectPending's negative probe still uses a macrotask bound): it resolves
 * the instant `save` call #n is ENTERED, so a test can `await` the signal it
 * expects and `Promise.race` against a signal it expects to stay pending. A
 * "hasn't started yet" assertion built that way fails LOUDLY (the race
 * resolves) instead of passing vacuously the way a `setTimeout(0)` drain
 * would if `apply()` ever grows another await.
 */
export class FakeStore implements DiagramStateStore {
  /** Number of `save` calls ENTERED (not necessarily completed). */
  entered = 0;
  /** Snapshots of every COMPLETED save, in completion order. */
  readonly saves: DiagramState[] = [];
  snapshot: DiagramState | null;
  loadCalls = 0;

  private readonly enteredGates = new Map<number, Deferred<void>>();

  constructor(
    private readonly hooks: FakeStoreHooks = {},
    initial: DiagramState | null = null,
  ) {
    this.snapshot = initial;
  }

  /**
   * A promise that resolves when `save` call #`callIndex` (0-based) is
   * entered. Safe to ask for before OR after the fact — an already-entered
   * call returns an already-resolved gate.
   */
  enteredGate(callIndex: number): Promise<void> {
    return this.gateFor(callIndex).promise;
  }

  private gateFor(callIndex: number): Deferred<void> {
    let gate = this.enteredGates.get(callIndex);
    if (!gate) {
      gate = deferred();
      this.enteredGates.set(callIndex, gate);
    }
    return gate;
  }

  async load(): Promise<DiagramState | null> {
    this.loadCalls += 1;
    if (this.hooks.onLoad) return this.hooks.onLoad();
    return this.snapshot;
  }

  async save(state: DiagramState): Promise<void> {
    const callIndex = this.entered++;
    // Signal BEFORE running the hook: the hook is what stalls, and the test
    // needs to know the call started even while it is parked.
    this.gateFor(callIndex).resolve();
    await this.hooks.onSave?.(state, callIndex);
    this.saves.push(state);
    this.snapshot = state;
  }
}

/**
 * Assert `promise` has NOT settled.
 *
 * Raced against a marker resolved after a full macrotask turn, so every
 * microtask the system under test could schedule has run. If the promise
 * settles anyway, the test fails with a real message instead of silently
 * proving nothing.
 */
export async function expectPending(promise: Promise<unknown>, label: string): Promise<void> {
  const marker = Symbol("pending");
  const winner = await Promise.race([
    promise.then(
      () => "resolved",
      () => "rejected",
    ),
    new Promise<symbol>((resolve) => setTimeout(() => resolve(marker), 0)),
  ]);
  if (winner !== marker) {
    throw new Error(`Expected ${label} to still be pending, but it ${String(winner)}`);
  }
}

/** Construct the service by hand (no Nest container) and run its init hook. */
export async function makeService(
  store: DiagramStateStore = new FakeStore(),
  generateId: () => string = seqIds(),
): Promise<DiagramStateService> {
  const service = new DiagramStateService(store, { generateId });
  await service.onModuleInit();
  return service;
}

/**
 * Deterministic id factory: id1, id2, id3, ... (mirrors diagram-core's).
 *
 * GAPS ARE NORMAL AFTER A FAILED WRITE. The reducer runs — and mints its ids —
 * before the resulting state is validated and before `store.save`, so an op
 * that is then REJECTED (commit-invariant failure, store error) has still
 * consumed sequence numbers. Nothing rewinds the counter. Assert on the shape
 * of the state that survived, not on the exact id a later op receives.
 */
export function seqIds(prefix = "id"): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

/** Externally settled promise. */
export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function field(id: string, overrides: Partial<DrawDBField> = {}): DrawDBField {
  return {
    id,
    name: id,
    type: "INT",
    primary: false,
    unique: false,
    notNull: false,
    increment: false,
    default: "",
    check: "",
    comment: "",
    ...overrides,
  };
}

export function table(id: string, overrides: Partial<DrawDBTable> = {}): DrawDBTable {
  return {
    id,
    name: id,
    x: 0,
    y: 0,
    fields: [field(`${id}_f1`)],
    comment: "",
    indices: [],
    color: "#175e7a",
    ...overrides,
  };
}

export function stateWith(partial: Partial<DiagramState>): DiagramState {
  return { ...createEmptyState(), ...partial };
}
