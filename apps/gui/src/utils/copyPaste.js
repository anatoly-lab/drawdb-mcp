/**
 * The pure half of the Edit menu's copy / cut / paste / duplicate
 * (../components/EditorHeader/ControlPanel.jsx): what a re-inserted entity
 * looks like, and what an arbitrary clipboard payload is allowed to become.
 *
 * FRAMEWORK-FREE on purpose - the interesting part of duplicate/paste is
 * id re-minting and payload recognition, and both are unit-testable
 * (../../test/copyPaste.test.js) only if they are not tangled up in the
 * component's contexts.
 *
 * ## What "insert" means for each entity type, and why they differ
 *
 * TABLES carry nanoid string ids, for themselves and for every field, so a
 * clone has to MINT ITS OWN: two tables sharing a table id would make
 * `tables.find(t => t.id === ...)` (the addressing every context write and
 * every relationship endpoint uses) ambiguous. Field ids only have to be
 * unique WITHIN their table, so re-minting them is not strictly required -
 * it is done anyway because it costs one `map` and it keeps the invariant
 * "no two field records in the document share an id", which is what a reader
 * of the state naturally assumes. It is safe with respect to indices: an
 * index addresses its columns by field NAME (see IndexDetails' `optionList`
 * in the tables side panel), never by field id.
 *
 * AREAS and NOTES are addressed by their ARRAY INDEX (CLAUDE.md, "Entity
 * IDs"), so there is nothing to mint: the id of an inserted one is simply the
 * next index, and their contexts re-pack every id after the splice. The
 * caller passes that index in, because only it knows the live collection.
 */

import { Validator } from "jsonschema";
import { nanoid } from "nanoid";

import { ObjectType } from "../data/constants";
import { areaSchema, noteSchema, tableSchema } from "../data/schemas";

/**
 * How far a duplicate/paste lands from the coordinates it was copied at, so
 * that it does not hide underneath the original. Upstream's 20px, spelled
 * once.
 */
export const PASTE_OFFSET = 20;

/** `name`, `name_copy`, `name_copy_2`, ... - stripped back to `name`. */
const COPY_SUFFIX = /_copy(?:_\d+)?$/;

/**
 * A table name that is free in `tables`, preferring the one it already has.
 *
 * Duplicating always collides (the source table is itself in `tables`), so a
 * duplicate reliably gets the `_copy` treatment; pasting into a diagram that
 * has never seen the table keeps the original name, which is what you want
 * when the clipboard came from another diagram.
 *
 * A name is not merely decoration here: the issues panel reports duplicate
 * table names (`duplicate_table_by_name`), and every SQL/DBML export emits one
 * `CREATE TABLE` per table, so two identically named tables produce a script
 * that does not run.
 *
 * The suffix is re-based rather than stacked, so duplicating `users_copy`
 * gives `users_copy_2` instead of `users_copy_copy`.
 */
export function uniqueTableName(name, tables = []) {
  const taken = new Set(tables.map((table) => table?.name));
  if (!taken.has(name)) return name;

  const base = `${name}`.replace(COPY_SUFFIX, "");
  let candidate = `${base}_copy`;
  for (let n = 2; taken.has(candidate); n += 1) {
    candidate = `${base}_copy_${n}`;
  }
  return candidate;
}

/**
 * A ready-to-insert copy of `table`: fresh table id, fresh field ids, a name
 * that is free in `tables`, and offset coordinates.
 *
 * Deep enough that the copy shares no MUTABLE structure with the source - the
 * `fields`/`indices` arrays and an index's `fields` list are rebuilt, so an
 * in-place write to one table can never reach the other. (Enum/set columns
 * carry their own `values` array; same treatment.)
 *
 * @param table    the source entity
 * @param tables   the live collection, read only to keep the name unique
 * @param options  `offset` in canvas px; `generateId` for tests
 */
export function cloneTableForInsert(
  table,
  tables = [],
  { offset = PASTE_OFFSET, generateId = nanoid } = {},
) {
  return {
    ...table,
    id: generateId(),
    name: uniqueTableName(table.name, tables),
    x: table.x + offset,
    y: table.y + offset,
    fields: (table.fields ?? []).map((field) => ({
      ...field,
      id: generateId(),
      ...(Array.isArray(field.values) && { values: [...field.values] }),
    })),
    indices: (table.indices ?? []).map((index) => ({
      ...index,
      ...(Array.isArray(index.fields) && { fields: [...index.fields] }),
    })),
  };
}

/**
 * A ready-to-insert copy of an INDEX-ADDRESSED entity (area or note): the id
 * the caller reserved for it, and offset coordinates.
 *
 * `nextIndex` must be the collection's next index - both contexts splice at
 * `data.id` and then re-pack, so a lower id silently shifts everything after
 * it.
 */
export function cloneIndexedForInsert(entity, nextIndex, { offset = PASTE_OFFSET } = {}) {
  return {
    ...entity,
    id: nextIndex,
    x: entity.x + offset,
    y: entity.y + offset,
  };
}

/**
 * What a parsed clipboard payload may be inserted as, or `ObjectType.NONE`.
 *
 * The clipboard is a SHARED, HOSTILE input: whatever the user last copied
 * anywhere is what arrives here. So recognition is positive-only - a payload
 * has to satisfy one of the three entity schemas (../data/schemas.js, whose
 * `required` lists include the `x`/`y`/`name`/`fields`... that the insert path
 * dereferences) or it is not pasted at all.
 *
 * Order is table -> area -> note, and the three are disjoint in practice: a
 * note has no `name`/`width` (area) and no `fields`/`indices` (table).
 */
export function classifyClipboardEntity(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return ObjectType.NONE;

  const validator = new Validator();
  if (validator.validate(obj, tableSchema).valid) return ObjectType.TABLE;
  if (validator.validate(obj, areaSchema).valid) return ObjectType.AREA;
  if (validator.validate(obj, noteSchema).valid) return ObjectType.NOTE;
  return ObjectType.NONE;
}
