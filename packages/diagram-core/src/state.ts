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
