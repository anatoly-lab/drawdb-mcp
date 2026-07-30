// MOVED from `apps/gui/src/utils/exportAs/dbml.js` (chunk 3).
//
// THE ONE NON-MECHANICAL EDIT: the original imported the GUI's i18n singleton
// so `cardinality()` could also match a TRANSLATED cardinality string (a
// legacy-diagram defence — live diagrams store the raw `Cardinality` values).
// i18n cannot follow into a framework-free core, so the translator is an
// OPTIONAL parameter instead: every GUI call site passes `i18n.t` and keeps
// byte-identical output, while a headless caller (the future backend state
// service) matches the raw values only.

import { Cardinality } from "../../constants.js";
import { typeMeta } from "../../data/datatypes.js";
import { isFunction, isKeyword } from "../../data/sql-literals.js";
import { escapeQuotes, foreignKeyList } from "../sql/shared.js";
import type { CodecDiagram, CodecField, CodecRelationship, HasEnums } from "../types.js";

// The dangling-relationship diagnostics below are kept verbatim; `columnCheck`
// announces its one drop the same way. `console` is present in every runtime
// this package targets, but it belongs to neither the ES2022 lib nor to a core
// that deliberately pulls in neither DOM nor @types/node — so declare exactly
// what is used, file-locally.
declare const console: { warn: (message: string) => void };

/** Translator seam for the legacy cardinality strings; identity by default. */
export type TranslateFn = (key: string) => string;

export interface ToDBMLOptions {
  /** Pass `i18n.t` from the GUI. Omit headlessly. */
  translate?: TranslateFn | undefined;
}

const IDENT_SAFE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function escapeIdentifier(s: string): string {
  return String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function quoteIdentifier(name: string | undefined): string | undefined {
  if (name == null) return name;
  const s = String(name);
  return IDENT_SAFE_RE.test(s) ? s : `"${escapeIdentifier(s)}"`;
}

function parseDefaultDbml(field: CodecField, database: string | undefined): string {
  if (isFunction(field.default)) {
    return `\`${field.default}\``;
  }

  if (isKeyword(field.default) || !typeMeta(database, field.type)?.hasQuotes) {
    return field.default;
  }

  return `'${escapeQuotes(field.default)}'`;
}

function columnDefault(field: CodecField, database: string | undefined): string {
  if (!field.default) {
    return "";
  }

  if (typeof field.default === "string" && !field.default.trim()) {
    return "";
  }

  return `default: ${parseDefaultDbml(field, database)}`;
}

/**
 * `check: `expr`` — the DBML column setting for a CHECK constraint.
 *
 * NEW, not a move: this exporter never emitted `field.check` and the importer
 * hard-coded it away, so a check constraint was lost in BOTH directions. Being
 * symmetric, no fixed-point test could see it; it was still real `export_dbml`
 * data loss.
 *
 * BACKTICK-DELIMITED because that is the only form `@dbml/parse` accepts for a
 * check expression (a quoted string is a parse error), and it is the convention
 * `parseDefaultDbml` above already uses for a function default.
 *
 * AN EXPRESSION CONTAINING A BACKTICK IS OMITTED, not emitted and not escaped:
 * DBML has no escape for a backtick inside a backtick-quoted expression, so such
 * an expression cannot be written at all. That is REACHABLE — `check` is free
 * text in the GUI field editor and a plain `z.string()` in `add_table`/
 * `add_field`, and backtick-quoted identifiers (`` `price` > 0 ``) are idiomatic
 * MySQL — and emitting it does not cost one column's check: the stray delimiter
 * ends the expression mid-token and `@dbml/parse` rejects the WHOLE DOCUMENT
 * ("Expect a comma ','"), so re-importing our own export yields nothing at all,
 * tables and refs included. Dropping one setting to keep the document parseable
 * is the same trade the `<>` skip in ./import.ts makes, and it is announced the
 * same way the dangling-relationship skips below are.
 *
 * NOT GATED on the type's `hasCheck`, unlike the SQL generators (which emit DDL
 * a server has to accept). `fromDBML` reads a check off any column, so gating
 * here would make `export_dbml` -> `import_dbml` lossy for exactly the columns
 * the editor let the user annotate.
 */
function columnCheck(field: CodecField): string {
  if (!field.check || !field.check.trim()) {
    return "";
  }

  if (field.check.includes("`")) {
    console.warn(
      `Column "${field.name}" check constraint omitted from DBML: an expression containing a backtick cannot be delimited (${field.check})`,
    );
    return "";
  }

  return `check: \`${field.check}\``;
}

function columnSettings(field: CodecField, database: string | undefined): string {
  let constraints: string[] = [];

  // Upstream's short-circuit-as-statement style, kept verbatim (this file is a
  // move, not a rewrite); `if (...) push(...)` would read better but would
  // stop the diff against the pre-move GUI file from being mechanical.
  /* eslint-disable @typescript-eslint/no-unused-expressions */
  field.primary && constraints.push("pk");
  field.increment && constraints.push("increment");
  field.notNull && constraints.push("not null");
  field.unique && constraints.push("unique");
  /* eslint-enable @typescript-eslint/no-unused-expressions */
  constraints.push(columnDefault(field, database));
  constraints.push(columnCheck(field));
  constraints.push(columnComment(field));

  constraints = constraints.filter((x) => Boolean(x));

  if (!constraints.length) {
    return "";
  }

  return ` [ ${constraints.join(", ")} ]`;
}

function cardinality(rel: CodecRelationship, translate: TranslateFn): string | undefined {
  switch (rel.cardinality) {
    case translate(Cardinality.ONE_TO_ONE):
    case Cardinality.ONE_TO_ONE:
      return "-";
    case translate(Cardinality.ONE_TO_MANY):
    case Cardinality.ONE_TO_MANY:
      return "<";
    case translate(Cardinality.MANY_TO_ONE):
    case Cardinality.MANY_TO_ONE:
      return ">";
  }
  // No match: the original switch fell through and returned undefined, which
  // the template literal then rendered as "undefined". Preserved.
  return undefined;
}

function fieldSize(field: CodecField, database: string | undefined): string {
  const typeMetadata = typeMeta(database, field.type);

  if ((typeMetadata?.isSized || typeMetadata?.hasPrecision) && field.size) return `(${field.size})`;

  return "";
}

function processComment(comment: string): string {
  if (comment.includes("\n")) {
    return `'''${comment}'''`;
  }

  return `'${escapeQuotes(comment)}'`;
}

function columnComment(field: CodecField): string {
  if (!field.comment || field.comment.trim() === "") {
    return "";
  }

  return `note: ${processComment(field.comment)}`;
}

function processType(type: string): string {
  // TODO: remove after a while
  if (type.toUpperCase() === "TIMESTAMP WITH TIME ZONE") {
    return "timestamptz";
  }

  return type.toLowerCase();
}

// Takes either relationship key: the list is resolved with the SQL codecs'
// shared `foreignKeyList` rule (`references` wins where a caller provides it),
// so the DBML side panel's `relationships` and the export menu's `references`
// both work.
export function toDBML(diagram: CodecDiagram & HasEnums, options: ToDBMLOptions = {}): string {
  const translate: TranslateFn = options.translate ?? ((key) => key);

  const generateRelString = (rel: CodecRelationship): string | null => {
    const startTable = diagram.tables.find((t) => t.id === rel.startTableId);
    if (!startTable) {
      console.warn(
        `Relationship "${rel.name}" references non-existent start table: ${rel.startTableId}`,
      );
      return null;
    }

    const startField = startTable.fields.find((f) => f.id === rel.startFieldId);
    if (!startField) {
      console.warn(
        `Relationship "${rel.name}" references non-existent start field: ${rel.startFieldId}`,
      );
      return null;
    }

    const endTable = diagram.tables.find((t) => t.id === rel.endTableId);
    if (!endTable) {
      console.warn(
        `Relationship "${rel.name}" references non-existent end table: ${rel.endTableId}`,
      );
      return null;
    }

    const endField = endTable.fields.find((f) => f.id === rel.endFieldId);
    if (!endField) {
      console.warn(
        `Relationship "${rel.name}" references non-existent end field: ${rel.endFieldId}`,
      );
      return null;
    }

    return `Ref ${quoteIdentifier(rel.name)} {\n\t${quoteIdentifier(startTable.name)}.${quoteIdentifier(startField.name)} ${cardinality(rel, translate)} ${quoteIdentifier(endTable.name)}.${quoteIdentifier(endField.name)} [ delete: ${rel.deleteConstraint.toLowerCase()}, update: ${rel.updateConstraint.toLowerCase()} ]\n}`;
  };

  let enumDefinitions = "";

  for (const table of diagram.tables) {
    for (const field of table.fields) {
      if ((field.type === "ENUM" || field.type === "SET") && Array.isArray(field.values)) {
        enumDefinitions += `enum ${quoteIdentifier(`${field.name}_${field.values!.join("_")}_t`)} {\n\t${field.values!.map((v) => quoteIdentifier(v)).join("\n\t")}\n}\n\n`;
      }
    }
  }

  return `${diagram.enums
    .map(
      (en) =>
        `enum ${quoteIdentifier(en.name)} {\n${en.values.map((v) => `\t${quoteIdentifier(v)}`).join("\n")}\n}\n\n`,
    )
    .join("\n\n")}${enumDefinitions}${diagram.tables
    .map(
      (table) =>
        `Table ${quoteIdentifier(table.name)} [headercolor: ${table.color}] {\n${table.fields
          .map(
            (field) =>
              `\t${quoteIdentifier(field.name)} ${
                field.type === "ENUM" || field.type === "SET"
                  ? quoteIdentifier(`${field.name}_${field.values!.join("_")}_t`)
                  : processType(field.type)
              }${fieldSize(field, diagram.database)}${columnSettings(field, diagram.database)}`,
          )
          .join("\n")}${
          table.indices.length > 0
            ? "\n\n\tindexes {\n" +
              table.indices
                .map(
                  (index) =>
                    `\t\t(${index.fields.map((f) => quoteIdentifier(f)).join(", ")}) [ name: '${
                      index.name
                    }'${index.unique ? ", unique" : ""} ]`,
                )
                .join("\n") +
              "\n\t}"
            : ""
        }${
          table.comment && table.comment.trim() !== ""
            ? `\n\n\tNote: ${processComment(table.comment)}`
            : ""
        }\n}`,
    )
    .join("\n\n")}\n\n${foreignKeyList(diagram)
    .map((rel) => generateRelString(rel))
    .filter((relStr) => relStr !== null)
    .join("\n\n")}`;
}
