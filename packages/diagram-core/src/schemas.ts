// Entity zod schemas for the DrawDB domain model.
//
// MOVED HERE from `packages/remote-control-contract/src/schemas.ts` (chunk 1
// of the diagram-core extraction). The contract package now re-exports these
// verbatim, so the wire protocol still agrees with the domain by
// construction. Dependency direction: contract -> diagram-core, never the
// reverse.
//
// These stay LENIENT (`z.looseObject`) because the GUI's context objects
// carry extra fields the backend never sets (`size`, `unsigned`, `locked`,
// note `color`/`width`/`height`, ...). Loose objects keep unknown keys on
// parse, so nothing the GUI returns is stripped.
//
// LENIENT ABOUT UNKNOWN KEYS IS NOT LENIENT ABOUT KNOWN ONES. The one field
// whose VALUE is closed is `database` (see `databaseSchema` below): it indexes
// the datatype and capability tables, so an unrecognised dialect is not an
// extra the app can ignore.
//
// ID MODEL (see CLAUDE.md "Common Gotchas"):
//   - tables / fields / relationships / enums / types: nanoid STRING ids.
//   - areas / notes: NUMERIC array-index ids on the GUI side. The backend
//     still addresses them with string ids on the wire (`id.toString()`),
//     which the GUI `parseInt`s — so command inputs use `z.string()` while
//     the area/note ENTITY schemas (outputs) use `z.number()`.

import { z } from "zod";

import { DB } from "./constants.js";

// ----- shared enums ---------------------------------------------------------

/**
 * The diagram's dialect: one of the seven `DB` ids, nothing else.
 *
 * WHY NOT `z.string()` (which is what this was). `database` is not decoration —
 * it INDEXES two lookup tables, `dbToTypes` (./data/datatypes.ts) and the GUI's
 * `databases` (apps/gui/src/data/databases.js), and now also the capability
 * table this module gates enums/types with. Both tables answer an unknown key
 * with a falsy miss value rather than throwing, so a bogus dialect does not
 * crash: it silently degrades EVERYTHING downstream at once — no column types
 * to pick from, no dialect name in the exported documentation, an empty SQL
 * export, and (before this schema) enums/types that no capability check could
 * reason about. `import_diagram` with `database: "not-a-db"` used to commit
 * exactly that state.
 *
 * WHERE IT BITES, deliberately. `diagramSchema` IS `diagramStateSchema`, which
 * the backend validates every commit against AND the remote-control contract
 * uses as the `openDiagram` / `pullDiagram` payload — so this rejects a bogus
 * dialect at all FIVE entry points at once: the `setDatabase` op, the
 * `importDiagram` op, the client's handshake OFFER, any state a store hands back
 * on restore, and (since the contract's `setDatabase` PUSH input is this schema
 * too — packages/remote-control-contract/src/client/diagram.contract.ts) the
 * server->GUI mirror of a committed switch. That is the point: validating only
 * the two ops would leave the handshake as an open door into the source of
 * truth, and the store's invariant is only worth something if no path can
 * bypass it.
 *
 * THE ONE VALUE THIS KNOWINGLY REJECTS: `"mssql"`, which is what upstream
 * called Transact-SQL until it was renamed to `"transactsql"` (drawdb commit
 * 897c125, 2024-07-06). A browser holding an IndexedDB row saved by a build
 * older than that would now fail its `openDiagram` offer instead of syncing.
 * It is not accepted here because the value is unusable anyway — `dbToTypes`
 * and `databases` have never had a `"mssql"` key, so such a document has no
 * datatypes and no dialect name in this build either — and because an alias
 * that resolves would put the client and the backend on DIFFERENT dialect
 * strings (the `adopted` verdict does not echo the state back). Normalising
 * legacy dialect values belongs where the row is read: apps/gui's load paths,
 * which already coerce a missing one (`d.database || DB.GENERIC`).
 */
export const databaseSchema = z.enum(DB);

export const cardinalitySchema = z.enum(["one_to_one", "one_to_many", "many_to_one"]);

export const referentialConstraintSchema = z.enum([
  "No action",
  "Restrict",
  "Cascade",
  "Set null",
  "Set default",
]);

// ----- entities -------------------------------------------------------------

export const fieldSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  primary: z.boolean(),
  unique: z.boolean(),
  notNull: z.boolean(),
  increment: z.boolean(),
  default: z.string(),
  check: z.string(),
  comment: z.string(),
});

export const tableSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  x: z.number(),
  y: z.number(),
  locked: z.boolean().optional(),
  fields: z.array(fieldSchema),
  comment: z.string(),
  indices: z.array(z.unknown()),
  color: z.string(),
});

export const relationshipSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  startTableId: z.string(),
  startFieldId: z.string(),
  endTableId: z.string(),
  endFieldId: z.string(),
  cardinality: cardinalitySchema,
  updateConstraint: referentialConstraintSchema,
  deleteConstraint: referentialConstraintSchema,
});

export const areaSchema = z.looseObject({
  id: z.number(),
  name: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  color: z.string(),
});

export const noteSchema = z.looseObject({
  id: z.number(),
  title: z.string(),
  content: z.string(),
  x: z.number(),
  y: z.number(),
});

export const enumSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  values: z.array(z.string()),
});

// GUI type fields are `{ name, type }` objects (ids are back-filled by the
// GUI's updateType handler), NOT full table fields — keep only name/type
// required and let loose parsing carry everything else.
export const typeFieldSchema = z.looseObject({
  name: z.string(),
  type: z.string(),
});

export const typeSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  fields: z.array(typeFieldSchema),
});

// Full diagram state as returned by `getDiagram`.
export const diagramSchema = z.looseObject({
  database: databaseSchema,
  tables: z.array(tableSchema),
  relationships: z.array(relationshipSchema),
  areas: z.array(areaSchema),
  notes: z.array(noteSchema),
  enums: z.array(enumSchema),
  types: z.array(typeSchema),
});

// `importDiagram` input: user-supplied JSON. The GUI handler defends against
// every missing key (defaults to empty arrays / preserves state) and even
// BACK-FILLS missing enum/type ids via ensureIds — so requiring the strict
// entity shapes here would reject legacy diagrams the app accepts today.
// Deliberately near-untyped.
export const diagramImportSchema = z.looseObject({
  // Tightened WITH `diagramSchema`'s: an import is the loudest way to set the
  // dialect, and a payload the state schema would refuse at commit time is
  // better refused here, where the error names the offending key.
  database: databaseSchema.optional(),
  tables: z.array(z.looseObject({})).optional(),
  relationships: z.array(z.looseObject({})).optional(),
  areas: z.array(z.looseObject({})).optional(),
  notes: z.array(z.looseObject({})).optional(),
  enums: z.array(z.looseObject({})).optional(),
  types: z.array(z.looseObject({})).optional(),
});

// ----- update payloads ------------------------------------------------------
// `update*` commands send a partial entity (never the id inside `updates`).

export const tableUpdatesSchema = tableSchema.omit({ id: true }).partial();
export const fieldUpdatesSchema = fieldSchema.omit({ id: true }).partial();
export const relationshipUpdatesSchema = relationshipSchema.omit({ id: true }).partial();
export const areaUpdatesSchema = areaSchema.omit({ id: true }).partial();
export const noteUpdatesSchema = noteSchema.omit({ id: true }).partial();
export const enumUpdatesSchema = enumSchema.omit({ id: true }).partial();
export const typeUpdatesSchema = typeSchema.omit({ id: true }).partial();

// ----- inferred TS types ----------------------------------------------------

export type DrawDBCardinality = z.infer<typeof cardinalitySchema>;
export type DrawDBReferentialConstraint = z.infer<typeof referentialConstraintSchema>;
export type DrawDBField = z.infer<typeof fieldSchema>;
export type DrawDBTable = z.infer<typeof tableSchema>;
export type DrawDBRelationship = z.infer<typeof relationshipSchema>;
export type DrawDBArea = z.infer<typeof areaSchema>;
export type DrawDBNote = z.infer<typeof noteSchema>;
export type DrawDBEnum = z.infer<typeof enumSchema>;
export type DrawDBTypeField = z.infer<typeof typeFieldSchema>;
export type DrawDBType = z.infer<typeof typeSchema>;
export type DrawDBDiagram = z.infer<typeof diagramSchema>;
export type DrawDBDiagramImport = z.infer<typeof diagramImportSchema>;
