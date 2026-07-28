import { nanoid } from "nanoid";
import { resolveDeps, withTypeDefaults } from "@drawdb-mcp/diagram-core";

/**
 * The field type-default backfill.
 *
 * MOVED into the core (chunk 3) together with `dbToTypes`, which it reads —
 * see `packages/diagram-core/src/data/field-defaults.ts` for the rationale.
 * Re-exported here because this module is the GUI's single entry point for
 * everything core-deps related.
 *
 * It stays the core's `applyFieldTypeDefaults` DEPENDENCY rather than its
 * default: the core defaults to identity, so the backfill is only active
 * where `mcpCoreDeps` is injected (see below).
 */
export { withTypeDefaults };

const generateId = () => nanoid();

/**
 * Deps for mutations that originate INSIDE the GUI (context functions driven
 * by the editor UI and by undo/redo).
 *
 * `applyFieldTypeDefaults` is deliberately left at the core's identity
 * default here: the GUI's own type picker (TableField.jsx) already writes
 * `size` itself, and the enum/type rename cascades call `updateField` with a
 * user-chosen name as the type — running the dbToTypes backfill on those
 * would be a behaviour change, not parity.
 *
 * `pan` is left at the origin — every op that spawns an entity at the canvas
 * pan goes through `coreDepsAtPan` instead.
 */
export const coreDeps = resolveDeps({ generateId });

/**
 * Deps for mutations that arrive over the remote-control (MCP) wire. Same as
 * `coreDeps` plus the field type-default backfill, which is exactly the
 * boundary `withTypeDefaults` has always guarded (useFieldHandlers.js).
 */
export const mcpCoreDeps = resolveDeps({
  generateId,
  applyFieldTypeDefaults: withTypeDefaults,
});

/**
 * Deps for the "spawn a new entity on the canvas" ops (addTable / addArea /
 * addNote), which place the entity relative to the current viewport pan.
 * `transform.pan` is a viewport concern the domain cannot know, so it is
 * injected per call.
 */
export function coreDepsAtPan(pan) {
  return resolveDeps({ generateId, pan });
}

/**
 * An id factory that mints each id once and REPLAYS it on later passes.
 *
 * React may invoke a state updater more than once for a single update
 * (StrictMode does so deliberately), so an updater that calls `nanoid()` is
 * impure - each pass would produce different ids. Core's `applyUpdateType`
 * back-fills ids for type fields that arrive without one, and the GUI has to
 * run it inside the updater (TypesContext holds no reference to `types`), so
 * the generator is pinned instead: call `rewind()` at the top of every pass
 * and each pass gets byte-identical output.
 *
 * The id COUNT is a function of the op payload alone, never of the state, so
 * replaying by call index is sound.
 */
export function replayingIds() {
  const minted = [];
  let cursor = 0;
  const generateId = () => {
    if (minted[cursor] === undefined) minted[cursor] = nanoid();
    const id = minted[cursor];
    cursor += 1;
    return id;
  };
  generateId.rewind = () => {
    cursor = 0;
  };
  return generateId;
}

/**
 * The areas/notes id seam.
 *
 * Areas and notes use array-index ids, so `applyAddArea`/`applyAddNote` derive
 * the new entity's id - and therefore its `area_<id>` / `note_<id>` name -
 * from `state.areas.length` / `state.notes.length`. That is correct for a
 * caller that owns a whole DiagramState (the backend), but the GUI cannot use
 * it directly:
 *
 *   - the id is needed SYNCHRONOUSLY (it goes into the entity, the undo entry
 *     and the return value) while the live array only grows on commit, and
 *   - two adds landing in the same React batch - e.g. parallel MCP
 *     `add_area` calls, which nothing serialises today - would both read the
 *     same stale length and mint the SAME id, breaking the id === index
 *     invariant that every area/note lookup depends on.
 *
 * So the providers keep a `nextIdRef` counter that advances synchronously on
 * every add and is re-synced to the array length on every commit, and hand
 * core a stand-in slice of exactly that length. INVARIANT: at rest
 * `nextIdRef.current === collection.length`, which is precisely the value core
 * would have computed itself - the ref only runs ahead mid-batch.
 *
 * Only `.length` is read on the add path and callers keep just `.result`
 * (the returned state is discarded), so the stand-in's contents never matter.
 */
export function reservedIndexSlice(nextId) {
  return new Array(nextId);
}
