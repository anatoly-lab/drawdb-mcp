// Subject-area ops. GUI parity source:
//   apps/gui/src/context/AreasContextProvider.jsx
//   apps/gui/src/remote-control/handlers/useAreaHandlers.js
//
// ID MODEL QUIRK: areas keep NUMERIC array-index ids that are REASSIGNED on
// every delete (`.map((e, i) => ({ ...e, id: i }))`), while the wire
// addresses them with strings that the handlers `parseInt`.

import { defaultAreaHeight, defaultAreaWidth, defaultBlue } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type { DrawDBArea } from "../schemas.js";
import type { AreasSlice } from "../slices.js";

function findArea(state: AreasSlice, wireId: string): DrawDBArea {
  const id = parseInt(wireId, 10);
  const area = state.areas.find((a) => a.id === id);
  if (!area) {
    throw new DiagramCoreError("NOT_FOUND", `Area with id "${wireId}" not found`, { id: wireId });
  }
  return area;
}

export function applyAddArea<S extends AreasSlice>(
  state: S,
  op: OpOf<"addArea">,
  deps: DiagramCoreDeps,
): { state: S; result: DrawDBArea } {
  // MATERIALIZED ADD: non-null `data` means "append this exact area".
  //
  // UNLIKE tables/enums/types, this is GUARDED. Area ids ARE the array index
  // (see the header note): appending an entity whose id is anything other than
  // the next index would immediately break every lookup and re-pack invariant
  // the rest of this module relies on — silently, and only visibly a few ops
  // later. So the id is validated FIRST and a mismatch is a VALIDATION error
  // naming both indices, rather than a corrupted collection.
  if (op.data != null) {
    if (op.data.id !== state.areas.length) {
      throw new DiagramCoreError(
        "VALIDATION",
        `addArea with data must carry the next index as its id: expected ${state.areas.length}, got ${op.data.id}`,
        { expected: state.areas.length, actual: op.data.id },
      );
    }
    return { state: { ...state, areas: [...state.areas, op.data] }, result: op.data };
  }

  // AreasContextProvider keeps `nextIdRef` synced to `areas.length` on every
  // commit, so the next id is always the array length.
  const id = state.areas.length;
  const width = defaultAreaWidth;
  const height = defaultAreaHeight;
  const area: DrawDBArea = {
    id,
    name: `area_${id}`,
    x: deps.pan.x - width / 2,
    y: deps.pan.y - height / 2,
    width,
    height,
    color: defaultBlue,
    locked: false,
  };

  return { state: { ...state, areas: [...state.areas, area] }, result: area };
}

export function applyUpdateArea<S extends AreasSlice>(state: S, op: OpOf<"updateArea">): S {
  const area = findArea(state, op.id);
  return {
    ...state,
    areas: state.areas.map((a) => (a.id === area.id ? { ...a, ...op.updates } : a)),
  };
}

export function applyDeleteArea<S extends AreasSlice>(state: S, op: OpOf<"deleteArea">): S {
  const area = findArea(state, op.id);
  return {
    ...state,
    // Index ids are re-packed after the removal — every area after the
    // deleted one shifts DOWN by one.
    areas: state.areas.filter((a) => a.id !== area.id).map((a, i) => ({ ...a, id: i })),
  };
}
