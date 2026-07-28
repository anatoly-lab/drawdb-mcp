// Enum ops (PostgreSQL-only entities). GUI parity source:
//   apps/gui/src/context/EnumsContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useEnumHandlers.js
//
// Enums use nanoid STRING ids — lookups are `e.id === id`, never parseInt.

import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBEnum } from "../schemas.js";
import type { EnumsSlice } from "../slices.js";
import { assertUniqueId } from "./duplicate-id.js";

export function applyAddEnum<S extends EnumsSlice>(
  state: S,
  op: OpOf<"addEnum">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBEnum } {
  // MATERIALIZED ADD: non-null `data` means "append this exact enum".
  // No index constraint (enums carry nanoid string ids, so nothing about the
  // collection's shape depends on where the entity lands) and no id minting —
  // the caller's entity is stored verbatim and handed straight back.
  // Id guarded like every verbatim append — rationale in ./duplicate-id.ts.
  if (op.data != null) {
    assertUniqueId("Enum", op.data.id, state.enums);
    return { state: { ...state, enums: [...state.enums, op.data] }, result: op.data };
  }

  // EnumsContextProvider names new enums after the CURRENT COUNT, not the id.
  const created: DrawDBEnum = {
    id: deps.generateId(),
    name: `enum_${state.enums.length}`,
    values: [],
  };

  return { state: { ...state, enums: [...state.enums, created] }, result: created };
}

export function applyUpdateEnum<S extends EnumsSlice>(state: S, op: OpOf<"updateEnum">): S {
  // useEnumHandlers.js deliberately does NOT pre-validate (functional updates
  // work even immediately after creation) — unknown id is a silent no-op.
  return {
    ...state,
    enums: state.enums.map((e) => (e.id === op.id ? { ...e, ...op.updates } : e)),
  };
}

export function applyDeleteEnum<S extends EnumsSlice>(state: S, op: OpOf<"deleteEnum">): S {
  if (!state.enums.some((e) => e.id === op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Enum with id "${op.id}" not found`, { id: op.id });
  }
  return { ...state, enums: state.enums.filter((e) => e.id !== op.id) };
}
