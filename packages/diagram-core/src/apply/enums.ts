// Enum ops (PostgreSQL-only entities). GUI parity source:
//   apps/gui/src/context/EnumsContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useEnumHandlers.js
//
// Enums use nanoid STRING ids — lookups are `e.id === id`, never parseInt.

import { supportsEnums } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBEnum } from "../schemas.js";
import type { DatabaseSlice, EnumsSlice } from "../slices.js";
import { hasEntityWithId } from "../state.js";
import { assertUniqueId } from "./duplicate-id.js";

/**
 * `addEnum`, gated on the diagram's dialect.
 *
 * WHY THE GATE. drawdb models enums as first-class PostgreSQL objects, and the
 * GUI renders them from the same capability table (`hasEnums` — the side panel
 * only mounts the Enums tab for a dialect that has them, and Workspace's
 * autosave only persists the key for one). Until now the reducer accepted
 * `addEnum` regardless, so `add_enum` on a MySQL diagram committed an entity the
 * user could not see, edit or delete, which the next GUI-driven save then
 * dropped behind the AI's back. A refusal is the honest answer: the request is
 * legible and well-formed, the domain simply does not offer it here —
 * `UNSUPPORTED`, which the remote-control router maps to `BAD_REQUEST`.
 *
 * `update*`/`delete*` are deliberately NOT gated (see below).
 *
 * THE SLICE IS `Partial` IN ITS DATABASE HALF, and that is what keeps the GUI
 * working: `EnumsContextProvider` calls this with `{ enums }` alone — its
 * dialect lives in a different React context — so a caller that does not state
 * a dialect gets no capability opinion, exactly as before. Everything that owns
 * a whole `DiagramState` (the backend, i.e. every MCP tool and every submitted
 * op) states one and is gated.
 */
export function applyAddEnum<S extends EnumsSlice & Partial<DatabaseSlice>>(
  state: S,
  op: OpOf<"addEnum">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBEnum } {
  if (state.database !== undefined && !supportsEnums(state.database)) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      `Enums are not supported by database "${state.database}"`,
      { database: state.database },
    );
  }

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

/**
 * NOT GATED ON THE DIALECT, on purpose — both here and in `applyDeleteEnum`.
 *
 * A state can still hold enums its dialect refuses: `openSession` and
 * `replaceState` write a whole state without going through an op, and the state
 * schema cannot express a cross-field rule, so a client that offers
 * "mysql + enums" is adopted as-is. Gating the edit paths too would make those
 * ghosts PERMANENT — unremovable through the very ops that exist to remove
 * them. Cleanup must always be possible, so only creation is refused.
 */
export function applyUpdateEnum<S extends EnumsSlice>(state: S, op: OpOf<"updateEnum">): S {
  // DELIBERATELY STRICTER THAN THE GUI CONTEXT THIS WAS PORTED FROM — see
  // `applyUpdateField` (./fields.ts) for the full argument. The plain map this
  // replaces made an unknown id a silent no-op, so `update_enum` reported
  // success for a typo'd id.
  //
  // THAT DOES NOT REINSTATE THE PRE-VALIDATION `useEnumHandlers.js` avoids: the
  // push handler still validates nothing, and `EnumsContextProvider.updateEnum`
  // asks `hasEntityWithId` INSIDE its `setEnums` updater rather than against the
  // render snapshot — which is what keeps "update immediately after creation"
  // working when both pushes land in one React batch.
  //
  // Message and `details` parity with `applyDeleteEnum` below. STRING ids only:
  // never parseInt an enum id (see the module header).
  if (!hasEntityWithId(state.enums, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Enum with id "${op.id}" not found`, { id: op.id });
  }

  return {
    ...state,
    enums: state.enums.map((e) => (e.id === op.id ? { ...e, ...op.updates } : e)),
  };
}

export function applyDeleteEnum<S extends EnumsSlice>(state: S, op: OpOf<"deleteEnum">): S {
  // Same accept condition as `applyUpdateEnum` above, through the same predicate.
  if (!hasEntityWithId(state.enums, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Enum with id "${op.id}" not found`, { id: op.id });
  }
  return { ...state, enums: state.enums.filter((e) => e.id !== op.id) };
}
