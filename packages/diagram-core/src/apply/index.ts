import { resolveDeps } from "../deps.js";
import type { DiagramCoreDepsInput } from "../deps.js";
import { parseOp } from "../ops.js";
import type { Op, OpResult, OpType } from "../ops.js";
import type { DiagramState } from "../state.js";
import { applyAddArea, applyDeleteArea, applyUpdateArea } from "./areas.js";
import { applyImportDiagramWithMeta, applySetDatabase } from "./diagram.js";
import { applyAddEnum, applyDeleteEnum, applyUpdateEnum } from "./enums.js";
import { applyAddField, applyDeleteField, applyUpdateField } from "./fields.js";
import { applyAddNote, applyDeleteNote, applyUpdateNote } from "./notes.js";
import {
  applyAddRelationship,
  applyDeleteRelationship,
  applyUpdateRelationship,
} from "./relationships.js";
import { applyAddTable, applyDeleteTable, applyUpdateTable } from "./tables.js";
import { applyAddType, applyDeleteType, applyUpdateType } from "./types.js";

// The per-entity apply functions are PUBLIC API too: they are what a caller
// whose state is sharded across several stores (the GUI's React contexts) can
// actually use — each one is generic over the narrow slice it touches (see
// ../slices.ts). `applyOp` below stays the entry point for a caller that owns
// a whole `DiagramState`.
export * from "./areas.js";
export * from "./diagram.js";
export * from "./enums.js";
export * from "./fields.js";
export * from "./notes.js";
export * from "./relationships.js";
export * from "./tables.js";
export * from "./types.js";

export interface ApplyOpOutcome<T extends OpType> {
  /** The NEW state. The input state is never mutated. */
  state: DiagramState;
  /** What the matching wire command returns today (`undefined` for the void ones). */
  result: OpResult<T>;
}

/**
 * Apply a single op to a diagram state.
 *
 * Pure and immutable: `state` is never mutated, a new state object (with new
 * arrays for the touched collections) is returned. Failures throw
 * `DiagramCoreError` — the same conditions, and mostly the same messages, the
 * GUI handlers throw today.
 */
export function applyOp<O extends Op>(
  state: DiagramState,
  op: O,
  deps?: DiagramCoreDepsInput,
): ApplyOpOutcome<O["type"]> {
  return applyParsedOp(state, parseOp(op), resolveDeps(deps)) as ApplyOpOutcome<OpType>;
}

/**
 * The dispatch table, over an ALREADY validated op and resolved deps.
 *
 * NOTE ON THE CASTS: every branch is cast to `ApplyOpOutcome<O["type"]>`.
 * TypeScript cannot check a return type that is indexed by the narrowed
 * member of a union (it will not relate `OpResultMap["addTable"]` to
 * `OpResultMap[O["type"]]` inside the switch), so the casts are UNCHECKED —
 * the op -> result pairing is guaranteed by `OpResultMap` and the tests, not
 * by the compiler. Keep them mechanical: one branch per op, no logic.
 */
function applyParsedOp(
  state: DiagramState,
  validated: Op,
  resolved: ReturnType<typeof resolveDeps>,
): ApplyOpOutcome<OpType> {
  // `undefined` is the value form of every void wire output.
  const voided = (next: DiagramState) => ({ state: next, result: undefined });

  switch (validated.type) {
    case "addTable":
      return applyAddTable(state, validated, resolved) as ApplyOpOutcome<OpType>;
    case "updateTable":
      return voided(applyUpdateTable(state, validated)) as ApplyOpOutcome<OpType>;
    case "deleteTable":
      return voided(applyDeleteTable(state, validated)) as ApplyOpOutcome<OpType>;

    case "addField":
      return voided(applyAddField(state, validated, resolved)) as ApplyOpOutcome<OpType>;
    case "updateField":
      return voided(applyUpdateField(state, validated, resolved)) as ApplyOpOutcome<OpType>;
    case "deleteField":
      return voided(applyDeleteField(state, validated)) as ApplyOpOutcome<OpType>;

    case "addRelationship":
      return voided(applyAddRelationship(state, validated)) as ApplyOpOutcome<OpType>;
    case "updateRelationship":
      return voided(applyUpdateRelationship(state, validated)) as ApplyOpOutcome<OpType>;
    case "deleteRelationship":
      return voided(applyDeleteRelationship(state, validated)) as ApplyOpOutcome<OpType>;

    case "addArea":
      return applyAddArea(state, validated, resolved) as ApplyOpOutcome<OpType>;
    case "updateArea":
      return voided(applyUpdateArea(state, validated)) as ApplyOpOutcome<OpType>;
    case "deleteArea":
      return voided(applyDeleteArea(state, validated)) as ApplyOpOutcome<OpType>;

    case "addNote":
      return applyAddNote(state, validated, resolved) as ApplyOpOutcome<OpType>;
    case "updateNote":
      return voided(applyUpdateNote(state, validated)) as ApplyOpOutcome<OpType>;
    case "deleteNote":
      return voided(applyDeleteNote(state, validated)) as ApplyOpOutcome<OpType>;

    case "addEnum":
      return applyAddEnum(state, validated, resolved) as ApplyOpOutcome<OpType>;
    case "updateEnum":
      return voided(applyUpdateEnum(state, validated)) as ApplyOpOutcome<OpType>;
    case "deleteEnum":
      return voided(applyDeleteEnum(state, validated)) as ApplyOpOutcome<OpType>;

    case "addType":
      return applyAddType(state, validated, resolved) as ApplyOpOutcome<OpType>;
    case "updateType":
      return voided(applyUpdateType(state, validated, resolved)) as ApplyOpOutcome<OpType>;
    case "deleteType":
      return voided(applyDeleteType(state, validated)) as ApplyOpOutcome<OpType>;

    case "setDatabase":
      return voided(applySetDatabase(state, validated)) as ApplyOpOutcome<OpType>;
    case "importDiagram":
      // NOT `voided`: the import reports what its id normalisation dropped.
      return applyImportDiagramWithMeta(state, validated, resolved) as ApplyOpOutcome<OpType>;
  }
}

/**
 * Fold a sequence of ops, returning the final state.
 * Deps are resolved once for the whole batch; each op is validated once.
 */
export function applyOps(
  state: DiagramState,
  ops: readonly Op[],
  deps?: DiagramCoreDepsInput,
): DiagramState {
  const resolved = resolveDeps(deps);
  return ops.reduce((acc, op) => applyParsedOp(acc, parseOp(op), resolved).state, state);
}
