import { nanoid } from "nanoid";

/**
 * BACK-FILL: an id that is already a string is kept VERBATIM; only a non-string
 * one is minted. The contract of `ensureEnumIds`/`ensureTypeIds`, and the one the
 * backend's `applyImportDiagram` uses (`normalizeIds` in
 * packages/diagram-core/src/apply/diagram.ts).
 *
 * Use this for a document that is being OPENED — a legacy Dexie/template row, an
 * imported file — where the ids that are already strings are the ones the rest of
 * the session, and the backend, will address.
 */
export const ID_BACKFILL = "backfill";

/**
 * RE-ISSUE: every id is minted, string or not. Use this when the result is a NEW
 * document that must not share ids with its source — forking a template into a
 * fresh diagram row, where the template row itself stays independently editable.
 */
export const ID_REISSUE = "reissue";

/** An entity as it actually arrives from a file/row: a plain object, or junk. */
function isEntity(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Bring a document's TABLE, FIELD and RELATIONSHIP ids into this fork's id model
 * and re-point the relationship endpoints at them.
 *
 * ## Why the GUI needs this at all
 *
 * The backend validates every committed state against the entity schemas, where
 * `id`, `startTableId`, `startFieldId`, `endTableId` and `endFieldId` are all
 * `z.string()`, and its `importDiagram` reducer NORMALISES what it is handed —
 * minting a string for every non-string id it finds. So a GUI that ships numeric
 * ids does not merely offend a schema: the two sides end up holding DIFFERENT
 * ids for the same entities, and the next `update*` op the user triggers names an
 * id the backend has never heard of. That is a `BAD_REQUEST`, which schedules a
 * repair `pullDiagram`, which replaces the user's document with the backend's.
 * Losing the diagram is the observable symptom of an id that was left numeric.
 *
 * The rule is therefore: **whatever the GUI ships, the backend must keep
 * verbatim.** This function is what makes that true, by applying the backend's
 * own normalisation BEFORE the payload reaches the contexts or the DOC op —
 * so the ids the editor holds and the ids the backend commits are the same ones.
 *
 * ## The trap
 *
 * LEGACY FIELD IDS RESTART AT 0 IN EVERY TABLE. `0` is an ordinary field id in
 * each table of a seeded template, so the old->new field mapping is keyed on the
 * (table, field) PAIR, never on the field id alone.
 *
 * Both maps are keyed on the RAW old value (`Map` uses SameValueZero), so `0` and
 * `"0"` stay distinct keys — a numeric id must not capture a string one that
 * merely looks like it. Kept ids go into the maps too (mapping to themselves), so
 * "was it re-minted?" never leaks into endpoint resolution and a MIXED payload
 * behaves.
 *
 * ## Unresolvable endpoints are DROPPED
 *
 * The payload is treated as the WHOLE UNIVERSE of tables and fields — which it is
 * at every call site: a template, an imported file, and (see `Modal.jsx`) the
 * imported half of a merge, because `importSQL` only ever resolves references
 * against the tables it itself parsed. A map miss therefore refers to nothing
 * that will exist, INCLUDING a string one: a mixed-quoting payload (`"id": 0` on
 * the table, `"startTableId": "0"` on the relationship) would otherwise pass the
 * string through and commit a dangling edge nothing downstream ever flags.
 *
 * Dropped rather than patched, because an unresolvable endpoint cannot be
 * repaired and shipping it only trades a silent dangling edge for a rejected
 * commit. The dropped relationships are RETURNED so a caller that wants to warn
 * can (none does today; the backend's equivalent reports them the same way).
 *
 * ## Not touched, because they are not id references
 *
 *   - a table's `indices`, which address their columns by NAME and carry only a
 *     table-local `id` nothing points at;
 *   - a field's `type`, which names an enum/custom type rather than its id;
 *   - a relationship's `name`, derived from table/field NAMES, so it survives
 *     re-issuing untouched;
 *   - `enums`/`types`, which have their own back-fill (`ensureEnumIds` /
 *     `ensureTypeIds`, applied through ./enumsTypes.js);
 *   - AREAS AND NOTES, whose ids ARE their array index — the model the whole app
 *     uses for them, so minting here would be the bug rather than the fix.
 *
 * Anything that is not the shape it claims to be (a non-object entity, a table
 * whose `fields` is not an array) is passed through UNCHANGED, so the failure is
 * reported by the state validation rather than by a `TypeError` in here.
 *
 * @param {{ tables?: unknown[], relationships?: unknown[] }} document Source
 *   document. Only these two keys are read; everything else is the caller's.
 * @param {object} [options]
 * @param {"backfill"|"reissue"} [options.mode] See `ID_BACKFILL` / `ID_REISSUE`.
 *   Defaults to `ID_BACKFILL` — the safe choice, since it changes only what is
 *   already illegal.
 * @param {() => string} [options.generateId] Id source; `nanoid` by default.
 *   Injected for the tests.
 * @returns {{ tables: object[], relationships: object[], droppedRelationships: object[] }}
 *   Fresh arrays (never the inputs), with `[]` standing in for a missing key.
 */
export function normalizeDiagramIds(document, { mode = ID_BACKFILL, generateId = nanoid } = {}) {
  const keep = (id) => mode === ID_BACKFILL && typeof id === "string";

  const tableIds = new Map();
  // (old table id) -> (old field id) -> new field id. See THE TRAP above.
  const fieldIds = new Map();

  const tables = (document?.tables ?? []).map((table) => {
    if (!isEntity(table)) return table;

    const oldTableId = table.id;
    const tableId = keep(oldTableId) ? oldTableId : generateId();
    tableIds.set(oldTableId, tableId);

    if (!Array.isArray(table.fields)) return { ...table, id: tableId };

    const scope = new Map();
    fieldIds.set(oldTableId, scope);

    const fields = table.fields.map((field) => {
      if (!isEntity(field)) return field;
      const fieldId = keep(field.id) ? field.id : generateId();
      scope.set(field.id, fieldId);
      return { ...field, id: fieldId };
    });

    return { ...table, id: tableId, fields };
  });

  const droppedRelationships = [];
  const relationships = [];

  for (const relationship of document?.relationships ?? []) {
    if (!isEntity(relationship)) {
      relationships.push(relationship);
      continue;
    }

    const oldStartTableId = relationship.startTableId;
    const oldEndTableId = relationship.endTableId;
    const normalized = {
      ...relationship,
      id: keep(relationship.id) ? relationship.id : generateId(),
      startTableId: tableIds.get(oldStartTableId),
      endTableId: tableIds.get(oldEndTableId),
      startFieldId: fieldIds.get(oldStartTableId)?.get(relationship.startFieldId),
      endFieldId: fieldIds.get(oldEndTableId)?.get(relationship.endFieldId),
    };

    if (
      normalized.startTableId === undefined ||
      normalized.endTableId === undefined ||
      normalized.startFieldId === undefined ||
      normalized.endFieldId === undefined
    ) {
      // Reported AS IT ARRIVED, never half-normalised: a caller's warning has to
      // name what the caller was given.
      droppedRelationships.push(relationship);
      continue;
    }

    relationships.push(normalized);
  }

  return { tables, relationships, droppedRelationships };
}
