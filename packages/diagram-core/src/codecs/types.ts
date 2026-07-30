// The (deliberately loose) diagram shape the SQL/DBML codecs read.
//
// WHY NOT `DiagramState`: the codecs are fed by three different callers with
// three different shapes:
//   - the GUI export menu   -> `{ tables, references, types, database, enums }`
//   - the remote-control    -> `{ database, tables, relationships, enums, types }`
//   - the DBML side panel   -> `{ tables, enums, relationships }` (no database)
// so `references`/`relationships` are both optional and `database` may be
// absent. `exportSQL` reconciles the two relationship keys ONCE, before it
// dispatches, with `withForeignKeys` from ./sql/shared.ts — `references` wins
// where a caller provides it (upstream `toPostgres`'s semantics), otherwise
// `relationships` is used. That is why the individual generators can keep
// reading `diagram.references` exactly as they were ported.

import type { DrawDBDiagram } from "../schemas.js";

/** What `getTypeString`/`getJsonType` need — the common ground between a table column and a composite-type member. */
export interface TypedField {
  name: string;
  type: string;
  /** A number in the datatype defaults, a numeric string when it came from an `<input>`. */
  size?: number | string | undefined;
  values?: string[] | undefined;
  increment?: boolean | undefined;
}

/** A table column. `default`/`check`/`comment` are always present on GUI fields (the zod schema requires them) and every generator reads them unguarded. */
export interface CodecField extends TypedField {
  id?: string | undefined;
  default: string;
  check: string;
  comment: string;
  primary?: boolean | undefined;
  unique?: boolean | undefined;
  notNull?: boolean | undefined;
  unsigned?: boolean | undefined;
  isArray?: boolean | undefined;
}

export interface CodecIndex {
  name: string;
  fields: string[];
  unique?: boolean | undefined;
}

export interface CodecTable {
  id?: string | undefined;
  name: string;
  comment: string;
  color?: string | undefined;
  fields: CodecField[];
  indices: CodecIndex[];
  /** PostgreSQL table inheritance. */
  inherits?: string[] | undefined;
}

export interface CodecRelationship {
  id?: string | undefined;
  name: string;
  startTableId: string;
  startFieldId: string;
  endTableId: string;
  endFieldId: string;
  cardinality?: string | undefined;
  updateConstraint: string;
  deleteConstraint: string;
}

export interface CodecEnum {
  name: string;
  values: string[];
}

export interface CodecType {
  name: string;
  comment?: string | undefined;
  fields: TypedField[];
}

export interface CodecDiagram {
  database?: string | undefined;
  tables: CodecTable[];
  /** The GUI export menu's name for the relationship list. Wins over `relationships` where present. */
  references?: CodecRelationship[] | undefined;
  /** The remote-control handler's name for the same list. */
  relationships?: CodecRelationship[] | undefined;
  enums?: CodecEnum[] | undefined;
  types?: CodecType[] | undefined;
}

// ----- "this generator dereferences that key unguarded" markers -------------
// `CodecDiagram` keeps `references`/`relationships`/`enums`/`types` optional
// because its three callers each send a different subset. Individual
// generators are stricter than that, and say so in their signature instead of
// asserting with `!` in the body.

/**
 * Requires the GUI export menu's relationship key.
 *
 * The four generators that ask for it (MySQL, MariaDB, MSSQL, Oracle) read
 * `diagram.references` directly, as ported. Reaching them with a
 * `relationships`-only diagram is a matter of normalising first —
 * `withForeignKeys(diagram)`, which is what `exportSQL` does.
 */
export interface HasReferences {
  references: CodecRelationship[];
}

/** Requires the remote-control handler's relationship key. */
export interface HasRelationships {
  relationships: CodecRelationship[];
}

export interface HasEnums {
  enums: CodecEnum[];
}

export interface HasTypes {
  types: CodecType[];
}

/**
 * A `DiagramState` is structurally a `CodecDiagram` for everything the codecs
 * read, but its entities are `looseObject` inferences (index signatures), so
 * TS will not narrow them automatically. Callers holding a real state use
 * this to hand it over.
 */
export function asCodecDiagram(state: DrawDBDiagram): CodecDiagram {
  return state as unknown as CodecDiagram;
}
