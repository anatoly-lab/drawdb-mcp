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
//
// THAT IS ALSO WHY `applyUpdateType`'s NOT_FOUND GUARD CANNOT BREAK THE INDEX
// MODE: `TypesContextProvider.updateType` and `.deleteType` branch on
// `typeof id === "number"` and never reach this module, each handling the index
// itself — `updateType` with `prev.map((item, index) => ...)`, `deleteType` with
// `prev.filter((e, i) => i !== id)` — and shipping the resulting ARRAY (nothing
// on the wire can address a type by index). So an index-addressed call never
// becomes an "unknown id" here — only the string-id branch reaches these
// reducers, and for it a missing id really is one.

import { supportsTypes } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBType, DrawDBTypeField } from "../schemas.js";
import type { DatabaseSlice, TypesSlice } from "../slices.js";
import { hasEntityWithId } from "../state.js";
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
  // DELIBERATELY STRICTER THAN THE GUI CONTEXT THIS WAS PORTED FROM — see
  // `applyUpdateField` (./fields.ts) for the full argument. The plain map this
  // replaces made an unknown id a silent no-op, so `update_type` reported
  // success for a typo'd id. The tolerance now lives at the GUI's two call
  // sites, BOTH inside `TypesContextProvider.updateType`'s string-id branch (the
  // `setTypes` updater and the derived-SET it ships when `updates.fields` is
  // present); the module header explains why the index branch never gets here.
  //
  // FIRST, BEFORE THE FIELD-ID BACK-FILL BELOW: an op that cannot land must not
  // consume `deps.generateId` on its way out, or a caller replaying a pinned
  // generator (`utils/diagramCore.js` `replayingIds`) would be left mid-sequence.
  //
  // Message and `details` parity with `applyDeleteType` below.
  if (!hasEntityWithId(state.types, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Type with id "${op.id}" not found`, { id: op.id });
  }

  // useTypeHandlers.js back-fills nanoid ids on incoming type fields so they
  // match the GUI data model; fields that already carry one are untouched.
  // `?.`: the old handler used `params.updates?.fields` — contexts call this
  // directly (bypassing parseOp), so a missing `updates` must stay a no-op,
  // same as applyUpdateField. That tolerance is about a missing PAYLOAD on an
  // address that RESOLVES, and is unaffected by the id guard above.
  const updates = op.updates?.fields
    ? {
        ...op.updates,
        fields: op.updates.fields.map((f: DrawDBTypeField) =>
          f.id ? f : { ...f, id: deps.generateId() },
        ),
      }
    : op.updates;

  return {
    ...state,
    types: state.types.map((t) => (t.id === op.id ? { ...t, ...updates } : t)),
  };
}

export function applyDeleteType<S extends TypesSlice>(state: S, op: OpOf<"deleteType">): S {
  // Same accept condition as `applyUpdateType` above, through the same predicate.
  if (!hasEntityWithId(state.types, op.id)) {
    throw new DiagramCoreError("NOT_FOUND", `Type with id "${op.id}" not found`, { id: op.id });
  }
  return { ...state, types: state.types.filter((t) => t.id !== op.id) };
}
