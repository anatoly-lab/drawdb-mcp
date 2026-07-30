import { nanoid } from "nanoid";

import { DB } from "./constants.js";
import type { DatabaseId } from "./constants.js";
import { DiagramCoreError } from "./errors.js";
import { diagramSchema } from "./schemas.js";
import type { DrawDBDiagram, DrawDBEnum, DrawDBTable, DrawDBType } from "./schemas.js";

/**
 * The full diagram state the core owns.
 *
 * Field set verified against the GUI's `getDiagram` handler
 * (apps/gui/src/remote-control/handlers/useDiagramHandlers.js), which returns
 * exactly `{ database, tables, relationships, areas, notes, enums, types }`.
 *
 * NOTE the Dexie record (apps/gui/src/components/Workspace.jsx) is a
 * different, wider PERSISTENCE dto: it renames `relationships` -> `references`
 * and adds `name`, `gistId`, `lastModified`, `todos`, `pan`, `zoom`,
 * `loadedFromGistId`, and only persists enums/types for databases that
 * support them. That mapping stays in the GUI; the domain uses the wire shape.
 */
export type DiagramState = DrawDBDiagram;

/** Alias so consumers can validate a whole state without knowing the schema name. */
export const diagramStateSchema = diagramSchema;

/**
 * A brand-new, empty diagram.
 *
 * `DB.GENERIC` is the GUI's initial `database`
 * (apps/gui/src/context/DiagramContextProvider.jsx: `useState(DB.GENERIC)`)
 * and the fallback `importDiagram` uses when the payload omits it.
 */
export function createEmptyState(database: DatabaseId = DB.GENERIC): DiagramState {
  return {
    database,
    tables: [],
    relationships: [],
    areas: [],
    notes: [],
    enums: [],
    types: [],
  };
}

/**
 * Back-fill nanoid ids on enums loaded from legacy diagrams or external
 * imports (DBML/SQL/JSON) that predate stable enum ids.
 * Safe to call with null/undefined — always returns an array.
 *
 * Ported verbatim from apps/gui/src/utils/ensureIds.js.
 */
export function ensureEnumIds(
  enums: readonly unknown[] | null | undefined,
  generateId: () => string = nanoid,
): DrawDBEnum[] {
  // Legacy diagrams store numeric ids (0, 1, 2…); only a string id is stable
  // and addressable over MCP (params arrive as JSON strings), so regenerate
  // anything that isn't already a string.
  return (enums ?? []).map((e) => {
    const entity = e as DrawDBEnum;
    return typeof entity.id === "string" ? entity : { ...entity, id: generateId() };
  });
}

/**
 * Back-fill nanoid ids on types (and their fields) loaded from legacy
 * diagrams or external imports that predate stable type ids.
 * Safe to call with null/undefined — always returns an array.
 *
 * Ported verbatim from apps/gui/src/utils/ensureIds.js.
 */
export function ensureTypeIds(
  types: readonly unknown[] | null | undefined,
  generateId: () => string = nanoid,
): DrawDBType[] {
  return (types ?? []).map((t) => {
    const entity = t as DrawDBType;
    const fields = entity.fields ?? [];
    if (typeof entity.id === "string" && fields.every((f) => typeof f.id === "string")) {
      return entity;
    }
    return {
      ...entity,
      id: typeof entity.id === "string" ? entity.id : generateId(),
      fields: fields.map((f) => (typeof f.id === "string" ? f : { ...f, id: generateId() })),
    };
  });
}

// ----- selectors ------------------------------------------------------------
// Only the trivial ones live here. Everything derived (SQL/DBML export) is
// explicitly out of scope for this chunk.

/** `getDiagram`: the GUI returns the live state as-is. */
export function selectDiagram(state: DiagramState): DiagramState {
  return state;
}

/**
 * `getTable`: lookup by id first, then by name.
 * Message parity with apps/gui/src/remote-control/handlers/useTableHandlers.js.
 */
export function selectTable(
  // Narrowed like the `apply*` functions (see slices.ts): a caller whose
  // tables live in their own store should not have to fake a whole state.
  // `Pick<DiagramState, "tables">` is inlined here because slices.ts imports
  // this module.
  state: Pick<DiagramState, "tables">,
  query: { tableId?: string | undefined; tableName?: string | undefined },
): DrawDBTable {
  let table: DrawDBTable | undefined;
  if (query.tableId) {
    table = state.tables.find((t) => t.id === query.tableId);
  } else if (query.tableName) {
    table = state.tables.find((t) => t.name === query.tableName);
  }

  if (!table) {
    throw new DiagramCoreError(
      "NOT_FOUND",
      `Table not found: ${query.tableId || query.tableName}`,
      query,
    );
  }

  return table;
}

/**
 * Is `id` present in `collection`? — the accept condition shared by every
 * reducer that addresses a flat collection by string id: `applyUpdateTable` /
 * `applyDeleteTable` (./apply/tables.ts) and the same pair for relationships,
 * enums and types. Each calls this on its happy path, so the predicate and
 * their `NOT_FOUND` guards cannot drift apart — and, within a collection,
 * `update*` and `delete*` provably accept the very same ids (the delete
 * cascades are extra work, not extra preconditions). (`hasField` below is the
 * two-level sibling, for a table/field PAIR; `applyUpdateArea`/
 * `applyUpdateNote` need neither — their ids are array indices and
 * `findArea`/`findNote` own that lookup.)
 *
 * WHY IT IS PUBLIC — the `update*` four, first of all. They REJECT an id they
 * cannot find, because an MCP tool answering "Table <typo> updated
 * successfully" while changing nothing is the most expensive failure mode on
 * that path. But the
 * GUI's context providers run those very same reducers INSIDE a
 * `setTables`/`setRelationships`/`setEnums`/`setTypes` updater, where a throw
 * kills the render instead of reaching a caller and the editor has no
 * ErrorBoundary — so each of them asks this first and hands the previous
 * collection back untouched when the answer is no. Sharing ONE predicate is
 * what keeps those skips from drifting away from what the reducers accept, in
 * a language that would not catch it.
 *
 * The `delete*` four have GUI callers on the same arrangement
 * (DiagramContextProvider's `deleteTable`/`deleteRelationship`,
 * EnumsContextProvider's `deleteEnum`, TypesContextProvider's `deleteType`),
 * and they ask this too — but for a narrower reason: each PRE-validates by
 * running the reducer against its render snapshot, so a genuinely unknown id
 * still throws NOT_FOUND out to the caller, and the in-updater ask only
 * absorbs a concurrent delete landing between that check and the commit.
 *
 * COLLECTION-FIRST, unlike the state-slice-first `selectTable`/`hasField`
 * above: the four collections differ only in which key holds them, so taking
 * the array is what lets one function serve all four instead of four
 * one-line near-duplicates — and it is the shape both callers already hold
 * (`state.tables` in the reducer, `prev` inside the updater). The internal
 * `assertUniqueId` in ./apply/duplicate-id.ts asks this same question of the
 * same collection type for the OPPOSITE verdict, and is implemented on it —
 * note it takes the collection LAST (`kind, id, taken`), so the two are
 * mirrors in intent, not in signature.
 *
 * A boolean rather than the entity, like `hasField`: no caller wants it — each
 * either runs the reducer or returns the previous collection untouched.
 */
export function hasEntityWithId(collection: readonly { id: string }[], id: string): boolean {
  return collection.some((entity) => entity.id === id);
}

/**
 * Is `fieldId` addressable on `tableId`? — i.e. exactly the condition
 * `applyUpdateField` accepts. That function calls this on its happy path
 * (apply/fields.ts), so the predicate and the reducer's NOT_FOUND guards
 * cannot drift apart.
 *
 * It is exported for the GUI's two `updateField` call sites
 * (context/DiagramContextProvider.jsx and
 * remote-control/handlers/useFieldHandlers.js): both run the reducer INSIDE a
 * `setTables` updater, where a throw kills the render instead of reaching a
 * caller, so they have to ask before applying. Sharing one predicate with the
 * reducer is what keeps their skip condition and its NOT_FOUND guard from
 * drifting apart in a language that would not catch it.
 *
 * DELIBERATELY NOT ROUTED THROUGH HERE: the equivalent lookup inlined in
 * DiagramContextProvider.deleteField. Not a general licence for delete to
 * diverge — the four flat `delete*` reducers share `hasEntityWithId` with their
 * `update*` siblings precisely because nothing separates them, and so do those
 * reducers' own in-updater GUI guards. `deleteField` is the one exception:
 * `applyDeleteField` resolves the table and the field as VALUES so it can
 * collapse both misses into one terse "Field not found" (message parity with
 * useFieldHandlers.js), so it has no predicate to share, and its
 * in-updater lookup is a concurrency tolerance layered on the strict
 * pre-validation the same function already did — not a restatement of what the
 * reducer accepts.
 *
 * A boolean rather than the field itself: neither call site wants the entity —
 * they hand `prev` back untouched when the answer is no — and returning one
 * read out of a snapshot they are about to replace would only invite using it.
 */
export function hasField(
  // Same narrowing as `selectTable` above, for the same reason.
  state: Pick<DiagramState, "tables">,
  tableId: string,
  fieldId: string,
): boolean {
  return state.tables.find((t) => t.id === tableId)?.fields.some((f) => f.id === fieldId) ?? false;
}
