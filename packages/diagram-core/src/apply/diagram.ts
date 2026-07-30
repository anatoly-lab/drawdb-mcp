// Diagram-level ops. GUI parity source:
//   apps/gui/src/remote-control/handlers/useDiagramHandlers.js

import { deepClone } from "../clone.js";
import { DB, supportsEnums, supportsTypes } from "../constants.js";
import type { DatabaseId } from "../constants.js";
import type { DiagramCoreDeps } from "../deps.js";
import { DiagramCoreError } from "../errors.js";
import type { OpOf } from "../ops.js";
import type {
  DrawDBArea,
  DrawDBEnum,
  DrawDBNote,
  DrawDBRelationship,
  DrawDBTable,
  DrawDBType,
} from "../schemas.js";
import type { DatabaseSlice, EnumsSlice, TypesSlice } from "../slices.js";
import { ensureEnumIds, ensureTypeIds } from "../state.js";
import type { DiagramState } from "../state.js";

/**
 * `setDatabase`, with ONE guard: the dialect must be able to hold what the
 * diagram already contains.
 *
 * The GUI validated nothing here (it is a raw `useState` setter) and neither
 * did this — but "raw setter" was only harmless while nothing else read
 * `database`. Now the enum/type ops gate on it, so an ungated switch is a way
 * to produce exactly the state those gates exist to prevent: a MySQL diagram
 * holding PostgreSQL enums, which the GUI can neither show (the side panel's
 * Enums tab is hidden for MySQL) nor persist (its autosave drops the key), and
 * which every MCP read still reports.
 *
 * WHY THIS REFUSES INSTEAD OF STRIPPING, unlike `importDiagram` below. Two
 * reasons, and the second is decisive:
 *   - a dialect switch is a metadata edit; silently deleting a user's enums and
 *     their values as a side effect of one is data loss they never asked for,
 *     and unlike an import there is no "here is the new document" framing that
 *     makes the deletion legible;
 *   - the WIRE CANNOT EXPRESS THE STRIP. The `setDatabase` push carries
 *     `{ database }` and nothing else, so a stripping backend would leave the
 *     attached GUI holding enums the source of truth had just deleted, with
 *     nothing in the protocol to tell it otherwise (a `generation` bump the GUI
 *     never sees a payload for). Refusing keeps both sides identical, needs no
 *     push at all, and tells the caller exactly what to delete first.
 *
 * REACHABLE, DELIBERATELY NARROW HOLES — three, and none of them is a way to
 * hide an unsupported entity from the user:
 *   - `openSession` / `replaceState` write a whole state without going through
 *     any op, and the state schema cannot express a cross-field rule, so a
 *     client offer of "mysql + enums" is still adopted;
 *   - `importDiagram` in MERGE mode can carry a `database` and thereby switch
 *     the dialect WITHOUT this guard — by design: an import resolves (it strips
 *     the unsupported collections, see `resolveEnums`) where a bare switch
 *     refuses, and it pushes the whole resulting document, so the GUI cannot be
 *     left out of step the way a stripping `setDatabase` would leave it.
 * Both are why `update*`/`delete*` on enums and types are NOT gated — see
 * ./enums.ts.
 *
 * The slice is `Partial` in its enum/type halves on purpose: a caller whose
 * dialect lives on its own (the GUI's `DiagramContext`, which holds `database`
 * and knows nothing about the enum/type contexts) passes neither collection and
 * gets the old raw-setter behaviour, because it has not stated what it holds.
 * A whole `DiagramState` always states it.
 */
export function applySetDatabase<S extends DatabaseSlice & Partial<EnumsSlice & TypesSlice>>(
  state: S,
  op: OpOf<"setDatabase">,
): S {
  assertDialectCanHold(op.database, state.enums, state.types);
  return { ...state, database: op.database };
}

function assertDialectCanHold(
  database: DatabaseId,
  enums: readonly DrawDBEnum[] | undefined,
  types: readonly DrawDBType[] | undefined,
): void {
  if (enums && enums.length > 0 && !supportsEnums(database)) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      `Cannot switch to database "${database}": it does not support enums, and the diagram has ${enums.length}. Delete them first.`,
      { database, enums: enums.length },
    );
  }
  if (types && types.length > 0 && !supportsTypes(database)) {
    throw new DiagramCoreError(
      "UNSUPPORTED",
      `Cannot switch to database "${database}": it does not support custom types, and the diagram has ${types.length}. Delete them first.`,
      { database, types: types.length },
    );
  }
}

/**
 * What an `importDiagram` had to throw away to produce a valid state.
 *
 * The op's own answer is still "the new state"; this is the part a CALLER has to
 * be able to tell its user about, because silence is the failure mode: an import
 * that quietly loses three foreign keys looks exactly like one that had none.
 * `import_dbml` already reports its dropped enums the same way
 * (apps/backend/src/mcp/primitives/essential/tools/import-dbml.tool.ts).
 *
 * ADDITIVE BY CONSTRUCTION: `applyImportDiagram` still returns the state (the
 * GUI's two handlers destructure it directly), and the meta rides on the OP
 * RESULT — `OpResultMap["importDiagram"]`, which was `undefined` and is now this
 * object, so a caller that ignores the result is unaffected.
 */
export interface ImportDiagramResult {
  /**
   * The payload's relationships that were DISCARDED because their endpoints
   * could not be resolved (see `normalizeIds`). Reported as they arrived, so a
   * caller can name them (`name`, `id`) in a warning.
   */
  droppedRelationships: readonly Record<string, unknown>[];
}

/**
 * `importDiagram`, keeping the historical signature: the NEW STATE.
 *
 * Use `applyImportDiagramWithMeta` when the dropped relationships matter (the
 * `applyOp` dispatch does).
 */
export function applyImportDiagram(
  state: DiagramState,
  op: OpOf<"importDiagram">,
  deps: DiagramCoreDeps,
): DiagramState {
  return applyImportDiagramWithMeta(state, op, deps).state;
}

export function applyImportDiagramWithMeta(
  state: DiagramState,
  op: OpOf<"importDiagram">,
  deps: DiagramCoreDeps,
): { state: DiagramState; result: ImportDiagramResult } {
  // `importDiagram` is the ONE op that stores caller-supplied entities
  // wholesale. Zod's parse only rebuilds the objects it describes — the loose
  // schemas' unknown keys, `z.array(z.looseObject({}))` entities and
  // `z.unknown()` values all pass through BY REFERENCE — so clone the payload
  // here to guarantee the new state shares nothing mutable with the caller.
  const imported = deepClone(op.diagram);
  const clear = op.clearCurrent !== false;

  // NORMALISE THE INCOMING PAYLOAD's ids (never the existing state's — see
  // `normalizeIds`). What comes back out is `DrawDBTable[]`/
  // `DrawDBRelationship[]` for real: every id is a string, and every surviving
  // relationship endpoint either names something in this payload or (merge mode
  // only) a string the current state can still account for.
  const { tables, relationships, droppedRelationships } = normalizeIds(
    imported.tables,
    imported.relationships,
    deps.generateId,
    clear,
  );
  const result: ImportDiagramResult = { droppedRelationships };

  // Areas and notes are still index-addressed, so there is nothing to re-mint
  // (see the NOTE on the clear path below).
  const areas = imported.areas as DrawDBArea[] | undefined;
  const notes = imported.notes as DrawDBNote[] | undefined;

  if (clear) {
    // Replace EVERY collection so nothing of the previous diagram leaks
    // through; a missing `database` falls back to the generic default.
    const database = imported.database ?? DB.GENERIC;
    return {
      state: {
        ...state,
        database,
        tables: tables ?? [],
        relationships: relationships ?? [],
        // NOTE: area/note ids are taken AS-IS (the GUI calls the raw setter and
        // never re-packs indices on import). A payload with gaps or duplicates
        // stays that way until the next add/delete.
        areas: areas ?? [],
        notes: notes ?? [],
        enums: resolveEnums(database, imported.enums, deps),
        types: resolveTypes(database, imported.types, deps),
      },
      result,
    };
  }

  // Merge mode: only keys present in the payload are replaced.
  const next: DiagramState = { ...state };
  if (imported.database !== undefined) next.database = imported.database;
  if (tables !== undefined) next.tables = tables;
  if (relationships !== undefined) next.relationships = relationships;
  if (areas !== undefined) next.areas = areas;
  if (notes !== undefined) next.notes = notes;
  // The RESULT has to satisfy the resulting dialect, so an unsupported half is
  // emptied even when the payload said nothing about it: a merge that switches
  // to MySQL would otherwise leave the previous document's enums behind.
  //
  // The `else if` also PRESERVES ARRAY IDENTITY for the ordinary case (payload
  // silent, dialect agrees), which the GUI's importDiagram handler depends on:
  // it skips the setter for every collection that came back by reference,
  // precisely so an absolute set does not clobber a functional update queued
  // earlier in the same React batch.
  if (imported.enums !== undefined) {
    next.enums = resolveEnums(next.database, imported.enums, deps);
  } else if (next.enums.length > 0 && !supportsEnums(next.database)) {
    next.enums = [];
  }
  if (imported.types !== undefined) {
    next.types = resolveTypes(next.database, imported.types, deps);
  } else if (next.types.length > 0 && !supportsTypes(next.database)) {
    next.types = [];
  }
  return { state: next, result };
}

/**
 * Imported enums, resolved against the target dialect.
 *
 * TWO THINGS AT ONCE, both of them the GUI's rule:
 *   - ids are BACK-FILLED (legacy exports and hand-written JSON predate stable
 *     enum ids), exactly as `ensureEnumIds` has always done here;
 *   - a dialect that has no enums resolves to NONE, which is
 *     `resolveEnumsTypes` in apps/gui/src/utils/enumsTypes.js verbatim
 *     (`databases[dbType].hasEnums ? ensureEnumIds(source.enums) : []`) — the
 *     rule every whole-document load, swap, import and version restore in the
 *     editor already applies.
 *
 * WHY IMPORT STRIPS WHERE `addEnum` THROWS. An import is a WHOLE DOCUMENT
 * arriving, most often from somewhere that never had a dialect to agree with
 * (a DBML file, a hand-written JSON, another tool's export). Refusing the
 * document over a collection the target dialect cannot render would throw away
 * the tables too, and the caller has no way to "fix" a file it does not own;
 * resolving is both what the GUI does and the only outcome that keeps the
 * import useful. `addEnum` is the opposite: a single, deliberate, addressable
 * request whose entire content is the unsupported entity. There is nothing left
 * to keep, so it gets a clean refusal instead of silence.
 *
 * A STRIP MUST NEVER BE SILENT, and it is the CALLER's job to say so, because
 * only the caller knows who is watching: `import_dbml` compares the enum count
 * it parsed with the one that landed and returns a `warnings` entry naming the
 * dialect and how to keep them (`set_database postgresql`), and it also stopped
 * defaulting the dialect to `generic` — a DBML payload states none, so the tool
 * passes the CURRENT diagram's dialect and only then does this function's rule
 * apply. See apps/backend/src/mcp/primitives/essential/tools/import-dbml.tool.ts.
 * The same obligation is why `normalizeIds` hands its dropped relationships back
 * (`ImportDiagramResult`).
 */
function resolveEnums(
  database: string,
  enums: readonly unknown[] | null | undefined,
  deps: DiagramCoreDeps,
): DrawDBEnum[] {
  return supportsEnums(database) ? ensureEnumIds(enums, deps.generateId) : [];
}

/** Imported types, resolved against the target dialect. See `resolveEnums`. */
function resolveTypes(
  database: string,
  types: readonly unknown[] | null | undefined,
  deps: DiagramCoreDeps,
): DrawDBType[] {
  return supportsTypes(database) ? ensureTypeIds(types, deps.generateId) : [];
}

// ----- id normalisation ------------------------------------------------------

/** An imported entity as it ACTUALLY arrives: `z.looseObject({})`, no more. */
type LooseEntity = Record<string, unknown>;

function isEntity(value: unknown): value is LooseEntity {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Re-mint the non-string ids of an INCOMING payload's tables, fields and
 * relationships, and re-point the relationship endpoints at the new ids.
 *
 * WHY. `diagramImportSchema` is deliberately near-untyped, but the STATE schema
 * is not: `id`, `startTableId`, `startFieldId`, `endTableId` and `endFieldId`
 * are all `z.string()`, and the backend validates every commit against it. Real
 * payloads still carry the pre-nanoid model — `id: 0, 1, 2…` on tables, on
 * fields, and on relationships — from the seeded templates, from IndexedDB rows
 * saved by an old build, and from any JSON exported before the id change. Left
 * alone they either fail the commit outright or (before that invariant landed)
 * produced a diagram whose every subsequent op was rejected.
 *
 * THE TRAP, and the reason this is not one flat map: LEGACY FIELD IDS RESTART
 * AT 0 IN EVERY TABLE. `0` is an ordinary field id in each table of a seeded
 * template, so the old->new field mapping is keyed on the (table, field) PAIR.
 * The GUI hit this first and solved it the same way — see `reIdTemplate` in
 * apps/gui/src/data/newDiagram.js, which this mirrors deliberately.
 *
 * BACK-FILL, NOT RE-ISSUE: an id that is ALREADY a string is kept verbatim, the
 * same contract as `ensureEnumIds`/`ensureTypeIds`. Both kinds go into the maps
 * anyway — a kept id maps to itself — so "was it re-minted?" never leaks into
 * endpoint resolution and a MIXED payload behaves.
 *
 * `clear` DECIDES WHAT AN UNMAPPED ENDPOINT MEANS, and the two answers are not
 * negotiable:
 *   - CLEAR mode replaces every collection, so the payload is the ENTIRE
 *     universe of tables and fields. An endpoint the maps do not contain refers
 *     to nothing that will exist — including a STRING one, which is the case
 *     worth spelling out: a mixed-quoting payload (`"id": 0` on the table,
 *     `"startTableId": "0"` on the relationship) used to pass the string through
 *     untouched and commit a dangling edge that nothing downstream would ever
 *     flag. A map hit is therefore REQUIRED, and a miss drops the relationship.
 *   - MERGE mode replaces only the keys the payload carries, so a relationship
 *     may legitimately point at a table the CURRENT STATE holds and the payload
 *     never mentions. A string endpoint is passed through there — it is a
 *     nanoid this function has no business judging — while a non-string one is
 *     still unresolvable and still dropped.
 *
 * DROPPED, NOT PATCHED (`reIdTemplate`'s precedent): an unresolvable endpoint
 * cannot be repaired, and emitting it would only trade a silent dangling edge
 * for a commit-time rejection of the whole import. The dropped entities are
 * RETURNED so the caller can warn — see `ImportDiagramResult`.
 *
 * DUPLICATE OLD IDS: LAST ONE WINS. Two tables sharing `id: 0` produce two
 * distinct new ids, but the map only remembers the second, so every endpoint
 * naming `0` resolves to the LAST table with that id. Such a payload is already
 * self-contradictory (it cannot say which table it means) and nothing here can
 * disambiguate it; the alternative — dropping every ambiguous edge — would lose
 * more for no more truth.
 *
 * NOT TOUCHED, because they are not id references:
 *   - a table's `indices`, which address their columns by NAME (`fields: [name]`
 *     — see apps/gui/src/components/EditorSidePanel/TablesTab/IndexDetails.jsx)
 *     and carry only a table-local `id` nothing else points at;
 *   - a field's `type`, which names an enum/custom type, not its id;
 *   - a relationship's `name`, derived from table/field names;
 *   - areas and notes, whose ids ARE their array index (the whole app addresses
 *     them that way).
 *
 * Anything that is not the shape it claims to be (a table whose `fields` is not
 * an array, a non-object entity) is passed through UNCHANGED so the commit-time
 * state validation reports it, instead of the reducer dying on a `TypeError`.
 */
function normalizeIds(
  tables: readonly LooseEntity[] | undefined,
  relationships: readonly LooseEntity[] | undefined,
  generateId: () => string,
  clear: boolean,
): {
  tables: DrawDBTable[] | undefined;
  relationships: DrawDBRelationship[] | undefined;
  droppedRelationships: readonly LooseEntity[];
} {
  // Keyed on the RAW old id, so `0` and `"0"` stay distinct keys (`Map` uses
  // SameValueZero); a stringified key would let a numeric id capture a string
  // one that merely looks like it.
  const tableIds = new Map<unknown, string>();
  // (old table id) -> (old field id) -> new field id. See THE TRAP above.
  const fieldIds = new Map<unknown, Map<unknown, string>>();

  const nextTables = tables?.map((table) => {
    if (!isEntity(table)) return table as unknown as DrawDBTable;

    const oldTableId = table["id"];
    const tableId = typeof oldTableId === "string" ? oldTableId : generateId();
    tableIds.set(oldTableId, tableId);

    const oldFields = table["fields"];
    if (!Array.isArray(oldFields)) {
      return { ...table, id: tableId } as unknown as DrawDBTable;
    }

    const scope = new Map<unknown, string>();
    fieldIds.set(oldTableId, scope);

    const fields = (oldFields as unknown[]).map((field) => {
      if (!isEntity(field)) return field;
      const oldFieldId = field["id"];
      const fieldId = typeof oldFieldId === "string" ? oldFieldId : generateId();
      scope.set(oldFieldId, fieldId);
      return { ...field, id: fieldId };
    });

    return { ...table, id: tableId, fields } as unknown as DrawDBTable;
  });

  // In clear mode the maps are the whole truth; in merge mode a string that
  // missed can still be a current-state id. See `clear` in the doc above.
  const resolveTableRef = (oldTableId: unknown): string | undefined => {
    const mapped = tableIds.get(oldTableId);
    if (mapped !== undefined) return mapped;
    if (clear) return undefined;
    return typeof oldTableId === "string" ? oldTableId : undefined;
  };

  const resolveFieldRef = (oldTableId: unknown, oldFieldId: unknown): string | undefined => {
    const mapped = fieldIds.get(oldTableId)?.get(oldFieldId);
    if (mapped !== undefined) return mapped;
    if (clear) return undefined;
    return typeof oldFieldId === "string" ? oldFieldId : undefined;
  };

  const droppedRelationships: LooseEntity[] = [];

  const nextRelationships = relationships
    ?.map((relationship) => {
      if (!isEntity(relationship)) return relationship;
      const oldId = relationship["id"];
      const oldStartTableId = relationship["startTableId"];
      const oldEndTableId = relationship["endTableId"];
      const normalized = {
        ...relationship,
        id: typeof oldId === "string" ? oldId : generateId(),
        startTableId: resolveTableRef(oldStartTableId),
        endTableId: resolveTableRef(oldEndTableId),
        startFieldId: resolveFieldRef(oldStartTableId, relationship["startFieldId"]),
        endFieldId: resolveFieldRef(oldEndTableId, relationship["endFieldId"]),
      };

      if (
        normalized.startTableId === undefined ||
        normalized.endTableId === undefined ||
        normalized.startFieldId === undefined ||
        normalized.endFieldId === undefined
      ) {
        // Reported AS IT ARRIVED: the caller's warning has to name what the
        // caller sent, not a half-normalised hybrid.
        droppedRelationships.push(relationship);
        return undefined;
      }

      return normalized;
    })
    .filter((relationship) => relationship !== undefined) as DrawDBRelationship[] | undefined;

  return {
    tables: nextTables as DrawDBTable[] | undefined,
    relationships: nextRelationships,
    droppedRelationships,
  };
}
