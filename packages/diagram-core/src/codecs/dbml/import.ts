// MOVED from `apps/gui/src/utils/importFrom/dbml.js` (chunk 3).
//
// Body unchanged. The edits are: local structural types for the @dbml/core
// AST and for what this function produces, `const x = {} as T` in place of
// the untyped `{}` accumulators, and `!` where strict indexing needs it.
// `@dbml/core` moved with it and is now a diagram-core dependency (identical
// version, `8.3.1-custom-metadata.0`).

import { Parser } from "@dbml/core";
import { nanoid } from "nanoid";

import { Cardinality, Constraint } from "../../constants.js";
import { arrangeTables } from "../../layout.js";

// ----- the slice of the @dbml/core AST this importer reads -------------------
// Structural, not the library's classes: the fork adds `headerColor`, and the
// published .d.ts models these as classes with far more surface than is read
// here. Narrow + explicit beats a wide `any`.

interface DbmlColumn {
  name: string;
  type: { type_name: string };
  dbdefault?: { value: string } | null;
  pk?: boolean;
  not_null?: boolean;
  increment?: boolean;
  note?: string | null;
}

interface DbmlIndex {
  id: number;
  columns: { value: string }[];
  name?: string | null;
  unique?: boolean;
}

interface DbmlTable {
  name: string;
  note?: string | null;
  headerColor?: string | null;
  fields: DbmlColumn[];
  indexes: DbmlIndex[];
}

interface DbmlEndpoint {
  tableName: string;
  fieldNames: string[];
  relation: string;
}

interface DbmlRef {
  endpoints: DbmlEndpoint[];
  onDelete?: string | null;
  onUpdate?: string | null;
}

interface DbmlEnum {
  name: string;
  values: { name: string }[];
}

interface DbmlAst {
  schemas: { tables: DbmlTable[]; refs: DbmlRef[]; enums: DbmlEnum[] }[];
}

// ----- what fromDBML produces ------------------------------------------------

export interface ParsedDbmlField {
  id: string;
  name: string;
  type: string;
  default: string;
  check: string;
  primary: boolean;
  unique: boolean;
  notNull: boolean;
  increment: boolean;
  comment: string;
}

export interface ParsedDbmlIndex {
  id: number;
  fields: string[];
  name: string;
  unique: boolean;
}

export interface ParsedDbmlTable {
  id: string;
  name: string;
  comment: string;
  color: string;
  fields: ParsedDbmlField[];
  indices: ParsedDbmlIndex[];
  /** Written by `arrangeTables`, not by the parse. */
  x?: number;
  y?: number;
}

export interface ParsedDbmlRelationship {
  id: string;
  name: string;
  startTableId: string;
  startFieldId: string;
  endTableId: string;
  endFieldId: string;
  /** Left UNSET when the endpoint relations are `*`-`*`, exactly as before. */
  cardinality?: string;
  updateConstraint: string;
  deleteConstraint: string;
}

export interface ParsedDbmlEnum {
  name: string;
  values: string[];
}

/**
 * The importable diagram a DBML source describes.
 *
 * NOTE there is no `database`, no `areas`, `notes` or `types` key — callers
 * decide what to do with the collections DBML cannot express (the GUI clears
 * them). Enums arrive WITHOUT ids; run `ensureEnumIds` before storing them.
 */
export interface ParsedDbmlDiagram {
  tables: ParsedDbmlTable[];
  enums: ParsedDbmlEnum[];
  relationships: ParsedDbmlRelationship[];
}

const parser = new Parser();

export function fromDBML(src: string): ParsedDbmlDiagram {
  const ast = parser.parse(src, "dbmlv2") as unknown as DbmlAst;

  const tables: ParsedDbmlTable[] = [];
  const enums: ParsedDbmlEnum[] = [];
  const relationships: ParsedDbmlRelationship[] = [];

  for (const schema of ast.schemas) {
    for (const table of schema.tables) {
      const parsedTable = {} as ParsedDbmlTable;
      parsedTable.id = nanoid();
      parsedTable.name = table.name;
      parsedTable.comment = table.note ?? "";
      parsedTable.color = table.headerColor ?? "#175e7a";
      parsedTable.fields = [];
      parsedTable.indices = [];

      for (const column of table.fields) {
        const field = {} as ParsedDbmlField;

        field.id = nanoid();
        field.name = column.name;
        field.type = column.type.type_name.toUpperCase();
        field.default = column.dbdefault?.value ?? "";
        field.check = "";
        field.primary = !!column.pk;
        field.unique = !!column.pk;
        field.notNull = !!column.not_null;
        field.increment = !!column.increment;
        field.comment = column.note ?? "";

        parsedTable.fields.push(field);
      }

      for (const idx of table.indexes) {
        const parsedIndex = {} as ParsedDbmlIndex;

        parsedIndex.id = idx.id - 1;
        parsedIndex.fields = idx.columns.map((x) => x.value);
        parsedIndex.name = idx.name ?? `${parsedTable.name}_index_${parsedIndex.id}`;
        parsedIndex.unique = !!idx.unique;

        parsedTable.indices.push(parsedIndex);
      }

      tables.push(parsedTable);
    }

    for (const ref of schema.refs) {
      const startTableName = ref.endpoints[0]!.tableName;
      const endTableName = ref.endpoints[1]!.tableName;
      const startFieldName = ref.endpoints[0]!.fieldNames[0];
      const endFieldName = ref.endpoints[1]!.fieldNames[0];

      const startTable = tables.find((t) => t.name === startTableName);
      if (!startTable) continue;

      const endTable = tables.find((t) => t.name === endTableName);
      if (!endTable) continue;

      const endField = endTable.fields.find((f) => f.name === endFieldName);
      if (!endField) continue;

      const startField = startTable.fields.find((f) => f.name === startFieldName);
      if (!startField) continue;

      const relationship = {} as ParsedDbmlRelationship;

      relationship.name = "fk_" + startTableName + "_" + startFieldName + "_" + endTableName;
      relationship.startTableId = startTable.id;
      relationship.endTableId = endTable.id;
      relationship.endFieldId = endField.id;
      relationship.startFieldId = startField.id;
      relationship.id = nanoid();

      // UPSTREAM BUG, PRESERVED: `onDelete` feeds updateConstraint and
      // `onUpdate` feeds deleteConstraint — the two are swapped.
      relationship.updateConstraint = ref.onDelete
        ? ref.onDelete[0]!.toUpperCase() + ref.onDelete.substring(1)
        : Constraint.NONE;
      relationship.deleteConstraint = ref.onUpdate
        ? ref.onUpdate[0]!.toUpperCase() + ref.onUpdate.substring(1)
        : Constraint.NONE;

      const startRelation = ref.endpoints[0]!.relation;
      const endRelation = ref.endpoints[1]!.relation;

      if (startRelation === "*" && endRelation === "1") {
        relationship.cardinality = Cardinality.MANY_TO_ONE;
      }

      if (startRelation === "1" && endRelation === "*") {
        relationship.cardinality = Cardinality.ONE_TO_MANY;
      }

      if (startRelation === "1" && endRelation === "1") {
        relationship.cardinality = Cardinality.ONE_TO_ONE;
      }

      relationships.push(relationship);
    }

    for (const schemaEnum of schema.enums) {
      const parsedEnum = {} as ParsedDbmlEnum;

      parsedEnum.name = schemaEnum.name;
      parsedEnum.values = schemaEnum.values.map((x) => x.name);

      enums.push(parsedEnum);
    }
  }

  const diagram: ParsedDbmlDiagram = { tables, enums, relationships };

  arrangeTables(diagram);

  return diagram;
}
