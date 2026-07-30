// MOVED from `apps/gui/src/utils/importFrom/dbml.js` (chunk 3).
//
// The move itself was mechanical: local structural types for the @dbml/core
// AST and for what this function produces, `const x = {} as T` in place of
// the untyped `{}` accumulators, and `!` where strict indexing needs it.
// `@dbml/core` moved with it and is now a diagram-core dependency (identical
// version, `8.3.1-custom-metadata.0`).
//
// SINCE THEN this importer has deliberately diverged from upstream drawdb in
// three places, each of which broke `export_dbml` -> `import_dbml` idempotence
// and is documented at its site below: the referential constraints were read off
// the wrong keys (swapped), the column type was stored with its arguments folded
// in (`VARCHAR(200)` instead of `{ type: "VARCHAR", size: 200 }`), and `unique`
// was inferred from `pk` instead of read from the column.
//
// FOUR FURTHER REPAIRS are not upstream divergences but this importer finally
// meeting the schema the backend validates every commit against — three of them
// used to fail the WHOLE import, not just the offending column: a numeric
// `default` is stringified, a referential action is lower-cased before it is
// re-cased, a `<>` (many-to-many) ref is skipped instead of committed without a
// cardinality, and a column `check` is carried through instead of hard-coded
// away. Each is documented at its site.
//
// TWO MORE ARE PLAIN BUGS, neither of them upstream's doing nor ours: an index's
// `id` was taken from `@dbml/parse`'s DOCUMENT-WIDE counter (so the second table
// with indexes got ids the GUI cannot address), and a COMPOSITE foreign key kept
// only its first column. See `parsedIndex.id` and `skippedComposite` below.
//
// EVERY REF THIS IMPORTER CANNOT STORE IS REPORTED, through `warnings` — see
// `describeSkippedRefs`. Silence is the failure mode the whole reporting rule in
// apps/backend/src/mcp/primitives/essential/tools/import-warnings.ts exists to
// prevent: an import that quietly lost every foreign key looks exactly like one
// that had none.
//
// The round-trip stability tests in test/codecs.test.ts are what hold the
// composition; the individual `preserves…` assertions there hold the halves that
// are lossy SYMMETRICALLY (a dropped `check` was invisible to a fixed point).

import { Parser } from "@dbml/core";
import { nanoid } from "nanoid";

import { Cardinality, Constraint } from "../../constants.js";
import { arrangeTables } from "../../layout.js";

// ----- the slice of the @dbml/core AST this importer reads -------------------
// Structural, not the library's classes: the fork adds `headerColor`, and the
// published .d.ts models these as classes with far more surface than is read
// here. Narrow + explicit beats a wide `any`.

interface DbmlColumnType {
  /**
   * The type AS WRITTEN, arguments included: `varchar(200)`, `decimal(10,2)`.
   * `args` is the same parenthesised text without the parentheses (`"200"`,
   * `"10,2"`), or null/absent for an unparameterised type.
   */
  type_name: string;
  args?: string | null;
}

/**
 * A `check: `expr`` setting. Only the expression is read: the parser also carries
 * a `name`, but a name is table-level-only syntax (`checks { … [name: '…'] }`) and
 * the domain has nowhere to put one.
 */
interface DbmlCheck {
  expression: string;
}

interface DbmlColumn {
  name: string;
  type: DbmlColumnType;
  /**
   * The parsed default literal, or absent. `value` is a JS NUMBER for a numeric
   * literal and a string for every other kind — see `columnDefault`, which is
   * the only thing allowed to read it.
   */
  dbdefault?: { value: string | number; type?: string } | null;
  /** Column-level CHECK constraints, in source order. DBML allows several. */
  checks?: DbmlCheck[] | null;
  pk?: boolean;
  unique?: boolean;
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
  /** The BARE type name, uppercased — never `VARCHAR(200)`; see `splitColumnType`. */
  type: string;
  /**
   * Present only when the DBML column carried type arguments — the KEY IS
   * ABSENT otherwise, never `undefined` and never `""`. A number for a single
   * integer argument (`varchar(200)` -> `200`), the raw argument text for
   * anything else (`decimal(10,2)` -> `"10,2"`, `varchar(max)` -> `"max"`),
   * which is the same number-or-string convention `importSQL` and the GUI's own
   * size/precision inputs use.
   *
   * NOTHING BACK-FILLS A MISSING SIZE ON THIS PATH. `withTypeDefaults` (the
   * datatype's `defaultSize`) is reached only through
   * `deps.applyFieldTypeDefaults`, which `applyAddField`/`applyUpdateField`
   * call and `applyImportDiagram` — the op a DBML import commits through —
   * does not. An unsized column therefore stays unsized in the stored diagram,
   * and the absent key is what keeps "the source stated no arguments" legible
   * to anything that later looks.
   */
  size?: number | string;
  default: string;
  check: string;
  primary: boolean;
  unique: boolean;
  notNull: boolean;
  increment: boolean;
  comment: string;
}

export interface ParsedDbmlIndex {
  /**
   * The index's POSITION IN ITS OWN TABLE. drawdb addresses an index by array
   * slot, not by identity — see `parsedIndex.id` in `fromDBML`.
   */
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
  /**
   * ALWAYS SET. `relationshipSchema.cardinality` is required, so a relationship
   * without one is not storable — see `cardinalityOf` and its call site for the
   * `<>` refs that used to produce exactly that.
   */
  cardinality: string;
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
  /**
   * One sentence per KIND of ref the parse had to drop, or an empty array.
   *
   * NOT diagram data — a caller must strip it (or ignore it) rather than store
   * it. It exists because the alternative is silence: the three skips in
   * `fromDBML`'s ref loop lose foreign keys the source stated, and an import that
   * quietly lost every foreign key looks exactly like one that had none (the
   * reporting rule, stated once in
   * apps/backend/src/mcp/primitives/essential/tools/import-warnings.ts).
   * `import_dbml` appends these to the `warnings` array it already returns.
   */
  warnings: string[];
}

const parser = new Parser();

/** A trailing argument list, as `type_name` carries it: `varchar(200)`, `decimal(10, 2)`. */
const TRAILING_ARGS_RE = /\s*\([^()]*\)\s*$/;

/**
 * Split a DBML column type into the domain model's `{ type, size }` pair.
 *
 * `@dbml/core` reports `type_name` WITH its arguments — a `varchar(200)` column
 * arrives as `{ type_name: "varchar(200)", args: "200" }` — but drawdb keeps the
 * two apart everywhere else: `{ type: "VARCHAR", size: 200 }` is what
 * `add_field`, the JSON `import_diagram` path and every `importSQL` module
 * produce. Folding the arguments into `type` (which this importer used to do)
 * makes the field unmatchable in BOTH lookup directions: `dbToTypes[type]` misses,
 * so nothing downstream knows the column is sized, has quotes or can increment,
 * and the GUI's type dropdown has no option equal to `"VARCHAR(200)"`.
 *
 * The split is SYNTACTIC, not table-driven: `fromDBML` is dialect-blind (DBML
 * names no database, which is why `ParsedDbmlDiagram` has no `database` key), so
 * there is no `dbToTypes` table to ask whether a type is sized. Whatever the
 * source wrote inside the parentheses is what the field carries, INCLUDING a
 * size the target dialect has no notion of: `int(11)` from MySQL-flavoured DBML
 * imported onto a PostgreSQL diagram re-exports as `INT(11)`, because
 * ../sql/postgres.ts and ../sql/oraclesql.ts append `(size)` with no capability
 * gate (../sql/mysql.ts, ../sql/mariadb.ts, ../sql/mssql.ts and ./export.ts do
 * gate it on `isSized`/`hasPrecision`). Dropping it here would be the worse
 * trade: this function cannot know the dialect the diagram is about to be
 * imported onto, so it would be discarding a size that dialect may well need.
 *
 * The uppercasing is deliberate and predates this split: enum- and
 * composite-type-valued columns go through it too, and the GUI's type dropdown
 * lists user-defined names uppercased (`TableField.jsx`), so `role user_role`
 * must become `USER_ROLE` to be selectable. Such a type has no arguments, so
 * only the case changes.
 */
function splitColumnType(type: DbmlColumnType): { type: string; size?: number | string } {
  const args = type.args?.trim();
  const name = (args ? type.type_name.replace(TRAILING_ARGS_RE, "") : type.type_name).toUpperCase();

  if (!args) return { type: name };

  return { type: name, size: /^\d+$/.test(args) ? Number(args) : args };
}

/**
 * A DBML referential action in the domain's casing: `set null` -> `Set null`.
 *
 * LOWER-CASED FIRST, and that is the whole point. `@dbml/parse` validates the
 * action CASE-INSENSITIVELY but stores the token VERBATIM, so third-party DBML
 * written `[delete: CASCADE]` (or `[update: Set Null]`) arrives as `"CASCADE"`;
 * capitalising only the first character leaves it `"CASCADE"`, which is not a
 * member of `referentialConstraintSchema` (../../schemas.ts) and therefore fails
 * the backend's commit validation — taking the ENTIRE import down with it,
 * tables and all, over one letter's case.
 *
 * One `.toLowerCase()` covers all five actions because `Constraint`
 * (../../constants.ts) is sentence-case: `no action`, `set null` and
 * `set default` need their first word capitalised and nothing else.
 */
function referentialConstraint(action: string | null | undefined): string {
  if (!action) return Constraint.NONE;
  const lower = action.toLowerCase();
  return lower[0]!.toUpperCase() + lower.substring(1);
}

/**
 * The domain cardinality a pair of DBML endpoint relations describes, or
 * `undefined` when there is none.
 *
 * `<>` (many-to-many) arrives as `*`-`*` and HAS NO EQUIVALENT: `Cardinality`
 * (../../constants.ts) models one-to-one, one-to-many and many-to-one only,
 * because drawdb draws a many-to-many as two foreign keys onto a junction table
 * rather than as one edge. The call site drops such a ref; see the reasoning
 * there.
 */
function cardinalityOf(startRelation: string, endRelation: string): string | undefined {
  if (startRelation === "*" && endRelation === "1") return Cardinality.MANY_TO_ONE;
  if (startRelation === "1" && endRelation === "*") return Cardinality.ONE_TO_MANY;
  if (startRelation === "1" && endRelation === "1") return Cardinality.ONE_TO_ONE;
  return undefined;
}

/**
 * A DBML column default in the domain's `default: string` form.
 *
 * `@dbml/parse` hands back a JS NUMBER for a numeric literal — `default: 0`
 * arrives as `{ type: "number", value: 0 }`, the token having gone through
 * `Number.parseFloat` — and a string for every other kind (`'active'` ->
 * `"active"`, `TRUE` -> `"true"`, `` `now()` `` -> `"now()"`). `fieldSchema.default`
 * is `z.string()` and the backend validates every commit against it
 * (`assertCommittable` in apps/backend/src/diagram-state/diagram-state.service.ts),
 * so ONE numeric-default column used to reject the whole import with
 * "tables.N.fields.M.default: expected string, received number". Our own exporter
 * emits exactly that DBML (`columnDefault` in ./export.ts writes a bare
 * `default: 0` for an INT column), which made `export_dbml` -> `import_dbml` a
 * hard failure for any diagram with a numeric default.
 *
 * `String(...)`, not `??`, because `??` does not coerce; and not `||` either,
 * because a `0` default is both numeric AND falsy. An absent default stays `""`
 * rather than becoming `"undefined"`.
 */
function columnDefault(dbdefault: DbmlColumn["dbdefault"]): string {
  const value = dbdefault?.value;
  return value === undefined || value === null ? "" : String(value);
}

/**
 * The column's CHECK expression in the domain's single-string form.
 *
 * This used to be hard-coded to `""`, which lost the constraint on import while
 * ./export.ts lost it on export — symmetric, so no fixed-point test could see
 * it, and real data loss both ways.
 *
 * A drawdb field holds ONE raw expression (every SQL generator emits it as
 * `CHECK(${field.check})`) while DBML lets a column carry several `check:`
 * settings. Several are AND-ed, each parenthesised so the join cannot change
 * meaning through operator precedence — `a OR b` AND-ed bare would bind as
 * `a OR (b AND …)`.
 *
 * TABLE-LEVEL checks (`checks { … }`, which the parser reports on the table, not
 * the column) are still dropped: they belong to no column, and the domain has no
 * table-level `check` slot to hold them.
 */
function columnCheck(checks: DbmlCheck[] | null | undefined): string {
  const expressions = (checks ?? [])
    .map((check) => check.expression.trim())
    .filter((expression) => expression !== "");

  if (expressions.length < 2) return expressions[0] ?? "";

  return expressions.map((expression) => `(${expression})`).join(" AND ");
}

/** How many skipped refs a warning names before it starts counting. */
const MAX_NAMED_REFS = 5;

/**
 * A skipped ref AS THE SOURCE WROTE IT: `posts.author_id -> users.id`.
 *
 * Endpoints, not `ref.name`: a DBML ref is usually unnamed (`Ref: a.b > c.d`),
 * and the endpoint pair is what the reader has to go and edit. Composite sides
 * are shown in full, because "only the first column was kept" is the very thing
 * being reported.
 */
function endpointLabel(endpoint: DbmlEndpoint): string {
  const fields = endpoint.fieldNames;
  return fields.length === 1
    ? `${endpoint.tableName}.${fields[0]}`
    : `${endpoint.tableName}.(${fields.join(", ")})`;
}

function refLabel(ref: DbmlRef): string {
  return `${endpointLabel(ref.endpoints[0]!)} -> ${endpointLabel(ref.endpoints[1]!)}`;
}

/**
 * One warning sentence for a batch of refs skipped for the SAME reason.
 *
 * Shape and wording deliberately match `describeDroppedRelationships` in
 * apps/backend/src/mcp/primitives/essential/tools/import-warnings.ts — count,
 * reason, a bounded list, then the remedy — because both end up in the same
 * `warnings` array of the same `import_dbml` answer and a caller (usually an AI)
 * should not have to tell two dialects apart.
 */
function describeSkippedRefs(labels: readonly string[], reason: string, remedy: string): string[] {
  if (labels.length === 0) return [];
  const named = labels.slice(0, MAX_NAMED_REFS);
  const omitted = labels.length - named.length;
  const list = omitted > 0 ? `${named.join(", ")}, … and ${omitted} more` : named.join(", ");
  return [
    `${labels.length} relationship(s) were not imported because ${reason}: ${list}. ${remedy}`,
  ];
}

export function fromDBML(src: string): ParsedDbmlDiagram {
  const ast = parser.parse(src, "dbmlv2") as unknown as DbmlAst;

  const tables: ParsedDbmlTable[] = [];
  const enums: ParsedDbmlEnum[] = [];
  const relationships: ParsedDbmlRelationship[] = [];

  // Refs this importer had to drop, grouped by REASON: one warning sentence per
  // group, not per ref (a 40-ref junction-heavy file would otherwise bury its
  // own answer). Collected across every schema, because `warnings` describes the
  // whole document.
  const skippedManyToMany: string[] = [];
  const skippedComposite: string[] = [];
  const skippedDangling: string[] = [];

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
        const { type, size } = splitColumnType(column.type);

        field.id = nanoid();
        field.name = column.name;
        field.type = type;
        if (size !== undefined) field.size = size;
        field.default = columnDefault(column.dbdefault);
        field.check = columnCheck(column.checks);
        field.primary = !!column.pk;
        // The column's OWN `unique` setting. Upstream read `column.pk` here,
        // which got both halves wrong at once: it INVENTED a redundant UNIQUE
        // alongside every primary key, and it never read the `unique` the DBML
        // actually stated — so a round trip walked the flag off `email` and onto
        // `id`. `@dbml/core` reports the two independently (a column-level
        // `unique` stays on the column; it is not folded into `indexes`), so
        // there is nothing to reconstruct here.
        field.unique = !!column.unique;
        field.notNull = !!column.not_null;
        field.increment = !!column.increment;
        field.comment = column.note ?? "";

        parsedTable.fields.push(field);
      }

      for (const [position, idx] of table.indexes.entries()) {
        const parsedIndex = {} as ParsedDbmlIndex;

        // THE POSITION IN THIS TABLE, not `idx.id - 1`. `@dbml/parse` numbers
        // indexes from 1 across the WHOLE DOCUMENT, so two tables with two
        // indexes each arrive as ids 1,2,3,4 — and `- 1` stored `[0, 1]` on the
        // first table and `[2, 3]` on the second. drawdb requires an index's
        // `id` to EQUAL its array slot: `TableInfo.jsx` renders each index with
        // `iid={k}` (the map index), `IndexDetails.jsx` matches `index.id === iid`
        // to edit or delete one, and the add button mints
        // `id: data.indices.length`. So every index on the second-and-later table
        // with indexes was uneditable and undeletable in the GUI, and collided
        // with the next index the user added.
        parsedIndex.id = position;
        parsedIndex.fields = idx.columns.map((x) => x.value);
        parsedIndex.name = idx.name ?? `${parsedTable.name}_index_${parsedIndex.id}`;
        parsedIndex.unique = !!idx.unique;

        parsedTable.indices.push(parsedIndex);
      }

      tables.push(parsedTable);
    }

    for (const ref of schema.refs) {
      // A ref the domain cannot express is SKIPPED WHOLE, not half-built — this
      // and the composite case below are the two such shapes. `<>`
      // (many-to-many) arrives as `*`-`*`, and leaving `cardinality` unset for it
      // — which is what this used to do — does not cost you that one ref:
      // `relationshipSchema.cardinality` is REQUIRED, so the relationship fails
      // the backend's commit validation and takes the ENTIRE import with it,
      // tables, enums and every other ref included.
      //
      // SKIPPED RATHER THAN MAPPED. The cardinality is not decoration: it is
      // what the canvas draws and what `export_sql`/`toDBML` re-emit, so
      // choosing one of drawdb's three would write a foreign-key direction the
      // source never stated — a silent integrity claim, which is the same class
      // of defect as the swapped referential actions below.
      //
      // REPORTED, through `warnings` — see `describeSkippedRefs`. A dropped
      // foreign key is indistinguishable from one the file never had, so every
      // skip in this loop (including the pre-existing dangling-endpoint one
      // below, which was silent) names itself.
      const cardinality = cardinalityOf(ref.endpoints[0]!.relation, ref.endpoints[1]!.relation);
      if (cardinality === undefined) {
        skippedManyToMany.push(refLabel(ref));
        continue;
      }

      // A COMPOSITE foreign key is SKIPPED, not truncated. `relationshipSchema`
      // (../../schemas.ts) joins exactly one column to one column —
      // `startFieldId`/`endFieldId` are single strings — so `(a, b) > (c, d)` has
      // no representation at all. Reading `fieldNames[0]` and committing, which
      // is what this used to do, produces a DIFFERENT constraint under the
      // source's name: a single-column FK that permits rows the composite one
      // forbids, then re-exported as if the file had said so. Two single-column
      // refs would be just as wrong for the same reason. Same trade as the `<>`
      // case above: one ref lost loudly beats an integrity claim the source never
      // made.
      if (ref.endpoints[0]!.fieldNames.length > 1 || ref.endpoints[1]!.fieldNames.length > 1) {
        skippedComposite.push(refLabel(ref));
        continue;
      }

      const startTableName = ref.endpoints[0]!.tableName;
      const endTableName = ref.endpoints[1]!.tableName;
      const startFieldName = ref.endpoints[0]!.fieldNames[0];
      const endFieldName = ref.endpoints[1]!.fieldNames[0];

      const startTable = tables.find((t) => t.name === startTableName);
      const endTable = tables.find((t) => t.name === endTableName);
      const startField = startTable?.fields.find((f) => f.name === startFieldName);
      const endField = endTable?.fields.find((f) => f.name === endFieldName);

      // One `continue` for all four dangling cases, because they are one fault
      // with one remedy ("that name is not in this document") and the caller gets
      // the same endpoint pair either way.
      //
      // DEFENSIVE, not routine: `@dbml/parse` resolves every ref against its own
      // symbol table and REFUSES the document otherwise ("Table 'nope' does not
      // exist in Schema 'public'"), so this fires only where the matching HERE
      // diverges from the parser's — the `find`s above compare an UNQUALIFIED
      // `t.name`, which cannot tell two same-named tables in different schemas
      // apart. Reported all the same: a skip nobody can explain is the worst kind.
      if (!startTable || !endTable || !startField || !endField) {
        skippedDangling.push(refLabel(ref));
        continue;
      }

      const relationship = {} as ParsedDbmlRelationship;

      relationship.name = "fk_" + startTableName + "_" + startFieldName + "_" + endTableName;
      relationship.startTableId = startTable.id;
      relationship.endTableId = endTable.id;
      relationship.endFieldId = endField.id;
      relationship.startFieldId = startField.id;
      relationship.id = nanoid();

      // DELIBERATE DIVERGENCE FROM UPSTREAM drawdb, which feeds `ref.onDelete`
      // into `updateConstraint` and `ref.onUpdate` into `deleteConstraint`.
      //
      // That swap is not cosmetic, it is a DATA-INTEGRITY CHANGE: a table
      // imported from `[ delete: set null, update: restrict ]` came back
      // emitting `ON DELETE RESTRICT ON UPDATE SET NULL`, i.e. the DDL now says
      // "refuse the delete" where the source said "null the child out". Being an
      // involution made it worse rather than better — every ODD number of
      // `export_dbml` -> `import_dbml` round trips silently inverts the
      // diagram's referential integrity while every even one looks correct — and
      // it applies to DBML written by any other tool (dbdiagram.io, dbml-cli)
      // just the same. The exporter has always emitted the pair correctly
      // (`generateRelString` in ./export.ts), so the importer is the half that
      // had to move.
      relationship.updateConstraint = referentialConstraint(ref.onUpdate);
      relationship.deleteConstraint = referentialConstraint(ref.onDelete);
      relationship.cardinality = cardinality;

      relationships.push(relationship);
    }

    for (const schemaEnum of schema.enums) {
      const parsedEnum = {} as ParsedDbmlEnum;

      parsedEnum.name = schemaEnum.name;
      parsedEnum.values = schemaEnum.values.map((x) => x.name);

      enums.push(parsedEnum);
    }
  }

  const warnings = [
    ...describeSkippedRefs(
      skippedManyToMany,
      "a DBML many-to-many (`<>`) ref has no drawdb cardinality",
      "drawdb draws a many-to-many as a junction table with one ref to each side; add that table and re-import.",
    ),
    ...describeSkippedRefs(
      skippedComposite,
      "a drawdb relationship joins one column to one column, so a composite (multi-column) foreign key cannot be represented",
      "Reference a single-column key instead, or keep the composite constraint in your DDL only.",
    ),
    ...describeSkippedRefs(
      skippedDangling,
      "an endpoint names no table and column this document defines",
      "Check the table and column names on both sides of the ref, including their schema qualifiers.",
    ),
  ];

  const diagram: ParsedDbmlDiagram = { tables, enums, relationships, warnings };

  arrangeTables(diagram);

  return diagram;
}
