// Custom composite type ops (PostgreSQL-only entities). GUI parity source:
//   apps/gui/src/context/TypesContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useTypeHandlers.js
//
// Types use nanoid STRING ids.
//
// DELIBERATELY NOT PORTED: TypesContext's dual-mode id shim (a NUMERIC id is
// treated as an array index). Its only caller is the GUI's TypeField.jsx,
// which still edits by index; nothing on the wire can express it (op ids are
// `z.string()`). Keeping the shim GUI-side keeps the domain single-meaning —
// an id is an id. See CLAUDE.md "Common Gotchas".

import { supportsTypes } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBType, DrawDBTypeField } from "../schemas.js";
import type { DatabaseSlice, TypesSlice } from "../slices.js";
import { assertUniqueId } from "./duplicate-id.js";

/**
 * `addType`, gated on the diagram's dialect — same rule, same reasoning and the
 * same `Partial` slice as `applyAddEnum` (./enums.ts), against `hasTypes`.
 *
 * NOTE THE ASYMMETRY IT INHERITS: `generic` HAS types but NOT enums, because
 * that is what upstream's `databases` table declares (only `hasTypes: true`).
 * So `addType` on a generic diagram succeeds while `addEnum` on the same
 * diagram is refused. Odd, but it is the GUI's own behaviour — its side panel
 * shows a Types tab and no Enums tab for generic — and the core following a
 * different rule than the editor is the worse failure.
 */
export function applyAddType<S extends TypesSlice & Partial<DatabaseSlice>>(
  state: S,
  op: OpOf<"addType">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBType } {
  if (state.database !== undefined && !supportsTypes(state.database)) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      `Custom types are not supported by database "${state.database}"`,
      { database: state.database },
    );
  }

  // MATERIALIZED ADD: non-null `data` means "append this exact type". Same as
  // enums — nanoid string ids, so no index constraint and no minting.
  // Id guarded like every verbatim append — rationale in ./duplicate-id.ts.
  if (op.data != null) {
    assertUniqueId("Type", op.data.id, state.types);
    return { state: { ...state, types: [...state.types, op.data] }, result: op.data };
  }

  // TypesContextProvider seeds an empty `comment` too (extra key kept by the
  // loose type schema) and names by CURRENT COUNT.
  const created: DrawDBType = {
    id: deps.generateId(),
    name: `type_${state.types.length}`,
    fields: [],
    comment: "",
  };

  return { state: { ...state, types: [...state.types, created] }, result: created };
}

/**
 * NOT GATED ON THE DIALECT, on purpose — both here and in `applyDeleteType`.
 * Same reasoning as ./enums.ts: adoption paths can still seed types a dialect
 * refuses, and cleanup must not be gated behind the capability that made them
 * unwelcome.
 */
export function applyUpdateType<S extends TypesSlice>(
  state: S,
  op: OpOf<"updateType">,
  deps: DiagramCoreDeps,
): S {
  // useTypeHandlers.js back-fills nanoid ids on incoming type fields so they
  // match the GUI data model; fields that already carry one are untouched.
  // `?.`: the old handler used `params.updates?.fields` — contexts call this
  // directly (bypassing parseOp), so a missing `updates` must stay a no-op,
  // same as applyUpdateField.
  const updates = op.updates?.fields
    ? {
        ...op.updates,
        fields: op.updates.fields.map((f: DrawDBTypeField) =>
          f.id ? f : { ...f, id: deps.generateId() },
        ),
      }
    : op.updates;

  // No pre-validation (functional updates) — unknown id is a silent no-op.
  return {
    ...state,
    types: state.types.map((t) => (t.id === op.id ? { ...t, ...updates } : t)),
  };
}

export function applyDeleteType<S extends TypesSlice>(state: S, op: OpOf<"deleteType">): S {
  if (!state.types.some((t) => t.id === op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Type with id "${op.id}" not found`, { id: op.id });
  }
  return { ...state, types: state.types.filter((t) => t.id !== op.id) };
}
