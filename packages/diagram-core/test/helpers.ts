import { expect } from "vitest";

import { createEmptyState } from "../src/index.js";
import type {
  DiagramCoreDepsInput,
  DiagramState,
  DrawDBField,
  DrawDBRelationship,
  DrawDBTable,
} from "../src/index.js";

/** Deterministic id factory: id1, id2, id3, ... */
export function seqIds(prefix = "id"): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

/** Default test deps: deterministic ids, origin pan, no field type defaults. */
export function testDeps(overrides: DiagramCoreDepsInput = {}): DiagramCoreDepsInput {
  return { generateId: seqIds(), ...overrides };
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

export function relationship(
  id: string,
  overrides: Partial<DrawDBRelationship> = {},
): DrawDBRelationship {
  return {
    id,
    name: id,
    startTableId: "t1",
    startFieldId: "t1_f1",
    endTableId: "t2",
    endFieldId: "t2_f1",
    cardinality: "many_to_one",
    updateConstraint: "No action",
    deleteConstraint: "No action",
    ...overrides,
  };
}

export function stateWith(partial: Partial<DiagramState>): DiagramState {
  return { ...createEmptyState(), ...partial };
}

/**
 * Runs `fn` and asserts the input state was not mutated in any way
 * (applyOp must be pure — later chunks rely on it for undo/replay).
 */
export function expectNoMutation<T>(state: DiagramState, fn: () => T): T {
  const before = structuredClone(state);
  try {
    return fn();
  } finally {
    expect(state).toEqual(before);
  }
}
