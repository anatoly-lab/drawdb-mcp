// The op vocabulary: one op per MUTATING wire command of the remote-control
// contract (`packages/remote-control-contract/src/client/*.contract.ts`).
//
// Each op is `{ type: <wire command name>, ...<the command's input> }`, so the
// mapping to the wire is mechanical and stays reviewable.
//
// DELIBERATELY NOT OPS:
//   - getDiagram / getTable — pure reads, exposed as selectors in `state.ts`.
//   - exportSQL / exportDBML / importDBML — need the SQL/DBML codecs, which
//     are chunk 3. `importDBML` is a mutation, but its state effect is
//     "parse DBML, then do what importDiagram does", so it will be expressible
//     as `parse -> importDiagram` once the parser moves.
//
// `addToHistory` is accepted (wire parity) and IGNORED: undo/redo stays a GUI
// concern, the core keeps no history.
//
// NULLABLE `data` ON THE `add*` OPS — two modes, one op:
//   - `data: null`     -> CREATE A DEFAULT entity: the reducer mints the id(s)
//                         and every default the GUI's context would, and
//                         returns the entity it built. This is the GUI's
//                         two-phase add (`addTable` then `updateTable`).
//   - `data: <entity>` -> MATERIALIZED APPEND: store this exact entity
//                         verbatim — no id minting, no defaults, no
//                         normalisation — and return the same object.
//     Areas and notes additionally REQUIRE `data.id` to equal the current
//     collection length, because their ids ARE the array index; a mismatch is
//     a `VALIDATION` error (see apply/areas.ts, apply/notes.ts).
//   `addRelationship` and `addField` have no null mode: they only ever carry a
//   materialised entity.

import { z } from "zod";

import type { ImportDiagramResult } from "./apply/diagram.js";
import { DiagramCoreError } from "./errors.js";
import {
  areaSchema,
  areaUpdatesSchema,
  databaseSchema,
  diagramImportSchema,
  enumSchema,
  enumUpdatesSchema,
  fieldSchema,
  fieldUpdatesSchema,
  noteSchema,
  noteUpdatesSchema,
  relationshipSchema,
  relationshipUpdatesSchema,
  tableSchema,
  tableUpdatesSchema,
  typeSchema,
  typeUpdatesSchema,
} from "./schemas.js";
import type { DrawDBArea, DrawDBEnum, DrawDBNote, DrawDBTable, DrawDBType } from "./schemas.js";

const addToHistory = z.boolean().optional();

// ----- tables ---------------------------------------------------------------

export const addTableOpSchema = z.object({
  type: z.literal("addTable"),
  data: tableSchema.nullable(),
  addToHistory,
});

export const updateTableOpSchema = z.object({
  type: z.literal("updateTable"),
  id: z.string(),
  updates: tableUpdatesSchema,
});

export const deleteTableOpSchema = z.object({
  type: z.literal("deleteTable"),
  id: z.string(),
  addToHistory,
});

// ----- fields ---------------------------------------------------------------

export const addFieldOpSchema = z.object({
  type: z.literal("addField"),
  tableId: z.string(),
  field: fieldSchema,
});

export const updateFieldOpSchema = z.object({
  type: z.literal("updateField"),
  tableId: z.string(),
  fieldId: z.string(),
  updates: fieldUpdatesSchema,
});

export const deleteFieldOpSchema = z.object({
  type: z.literal("deleteField"),
  tableId: z.string(),
  fieldId: z.string(),
  addToHistory,
});

// ----- relationships --------------------------------------------------------

export const addRelationshipOpSchema = z.object({
  type: z.literal("addRelationship"),
  data: relationshipSchema,
  addToHistory,
});

export const updateRelationshipOpSchema = z.object({
  type: z.literal("updateRelationship"),
  id: z.string(),
  updates: relationshipUpdatesSchema,
});

export const deleteRelationshipOpSchema = z.object({
  type: z.literal("deleteRelationship"),
  id: z.string(),
  addToHistory,
});

// ----- areas ----------------------------------------------------------------

export const addAreaOpSchema = z.object({
  type: z.literal("addArea"),
  data: areaSchema.nullable(),
  addToHistory,
});

export const updateAreaOpSchema = z.object({
  type: z.literal("updateArea"),
  id: z.string(),
  updates: areaUpdatesSchema,
});

export const deleteAreaOpSchema = z.object({
  type: z.literal("deleteArea"),
  id: z.string(),
  addToHistory,
});

// ----- notes ----------------------------------------------------------------

export const addNoteOpSchema = z.object({
  type: z.literal("addNote"),
  data: noteSchema.nullable(),
  addToHistory,
});

export const updateNoteOpSchema = z.object({
  type: z.literal("updateNote"),
  id: z.string(),
  updates: noteUpdatesSchema,
});

export const deleteNoteOpSchema = z.object({
  type: z.literal("deleteNote"),
  id: z.string(),
  addToHistory,
});

// ----- enums ----------------------------------------------------------------

export const addEnumOpSchema = z.object({
  type: z.literal("addEnum"),
  data: enumSchema.nullable(),
  addToHistory,
});

export const updateEnumOpSchema = z.object({
  type: z.literal("updateEnum"),
  id: z.string(),
  updates: enumUpdatesSchema,
});

export const deleteEnumOpSchema = z.object({
  type: z.literal("deleteEnum"),
  id: z.string(),
  addToHistory,
});

// ----- types ----------------------------------------------------------------

export const addTypeOpSchema = z.object({
  type: z.literal("addType"),
  data: typeSchema.nullable(),
  addToHistory,
});

export const updateTypeOpSchema = z.object({
  type: z.literal("updateType"),
  id: z.string(),
  updates: typeUpdatesSchema,
});

export const deleteTypeOpSchema = z.object({
  type: z.literal("deleteType"),
  id: z.string(),
  addToHistory,
});

// ----- diagram --------------------------------------------------------------

export const setDatabaseOpSchema = z.object({
  type: z.literal("setDatabase"),
  // `databaseSchema`, not `z.string()`: the op that SETS the dialect is the
  // last place that should accept one the state schema would refuse at commit
  // time (rationale in schemas.ts). A bogus value is now a `VALIDATION` error
  // naming the seven legal ids, instead of a state nothing downstream can
  // index.
  database: databaseSchema,
});

export const importDiagramOpSchema = z.object({
  type: z.literal("importDiagram"),
  diagram: diagramImportSchema,
  clearCurrent: z.boolean().optional(),
});

// ----- union ----------------------------------------------------------------

export const opSchema = z.discriminatedUnion("type", [
  addTableOpSchema,
  updateTableOpSchema,
  deleteTableOpSchema,
  addFieldOpSchema,
  updateFieldOpSchema,
  deleteFieldOpSchema,
  addRelationshipOpSchema,
  updateRelationshipOpSchema,
  deleteRelationshipOpSchema,
  addAreaOpSchema,
  updateAreaOpSchema,
  deleteAreaOpSchema,
  addNoteOpSchema,
  updateNoteOpSchema,
  deleteNoteOpSchema,
  addEnumOpSchema,
  updateEnumOpSchema,
  deleteEnumOpSchema,
  addTypeOpSchema,
  updateTypeOpSchema,
  deleteTypeOpSchema,
  setDatabaseOpSchema,
  importDiagramOpSchema,
]);

export type Op = z.infer<typeof opSchema>;
export type OpType = Op["type"];

/** Narrow the union to a single op by its `type`. */
export type OpOf<T extends OpType> = Extract<Op, { type: T }>;

/**
 * What each op returns, mirroring the wire command's output.
 *
 * The "two-phase add" commands return an entity (the GUI hands the freshly
 * created default entity back so the caller can address it). `importDiagram`
 * returns REPAIR META (`ImportDiagramResult`) — what its normalisation had to
 * discard, so the tool layer can warn instead of losing foreign keys silently;
 * it used to be `undefined`, and a caller that ignores the result is unaffected.
 * Every other command is `void` on the wire today.
 */
export interface OpResultMap {
  addTable: DrawDBTable;
  updateTable: undefined;
  deleteTable: undefined;
  addField: undefined;
  updateField: undefined;
  deleteField: undefined;
  addRelationship: undefined;
  updateRelationship: undefined;
  deleteRelationship: undefined;
  addArea: DrawDBArea;
  updateArea: undefined;
  deleteArea: undefined;
  addNote: DrawDBNote;
  updateNote: undefined;
  deleteNote: undefined;
  addEnum: DrawDBEnum;
  updateEnum: undefined;
  deleteEnum: undefined;
  addType: DrawDBType;
  updateType: undefined;
  deleteType: undefined;
  setDatabase: undefined;
  importDiagram: ImportDiagramResult;
}

export type OpResult<T extends OpType> = OpResultMap[T];

/**
 * Validate an op payload, throwing a typed `VALIDATION` error.
 *
 * COPY SEMANTICS — do not over-trust this: zod rebuilds only what the schema
 * describes, so the returned op is a SHALLOW-ish copy. Anything the schemas
 * leave opaque still points at the caller's objects: the loose schemas'
 * unknown keys, `z.unknown()` values (e.g. table `indices`) and
 * `diagramImportSchema`'s `z.array(z.looseObject({}))` entities. Only
 * `importDiagram` deep-clones its payload (see apply/diagram.ts); `addField`
 * and `addRelationship` also store the entity wholesale, where zod's rebuild
 * covers the known keys but unknown loose keys stay caller-owned — accepted,
 * since wire payloads are freshly deserialized per request.
 */
export function parseOp(op: unknown): Op {
  const result = opSchema.safeParse(op);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    const type =
      typeof op === "object" && op !== null && "type" in op ? String(op.type) : "<unknown>";
    throw new DiagramCoreError(
      "VALIDATION",
      `Invalid op "${type}": ${detail}`,
      result.error.issues,
    );
  }
  return result.data;
}
