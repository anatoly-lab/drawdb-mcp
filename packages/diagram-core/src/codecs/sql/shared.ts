// MOVED from `apps/gui/src/utils/exportSQL/shared.js` (chunk 3).
// Bodies unchanged; the only edits are type annotations and the
// `dbToTypes[db][t]` -> `typeMeta(db, t)` swap (see data/datatypes.ts).

import { DB } from "../../constants.js";
import { typeMeta } from "../../data/datatypes.js";
import { isFunction, isKeyword } from "../../data/sql-literals.js";
import type { CodecDiagram, CodecRelationship, CodecTable, HasReferences } from "../types.js";

/**
 * THE ONE FALLBACK RULE for "which key holds this diagram's relationship list".
 *
 * The codecs are fed two different names for the same list: the GUI export menu
 * sends `references`, the backend's `DiagramState` sends `relationships`.
 * `toPostgres` always coped (`references || relationships`); this generalises
 * that single expression so every dialect shares it instead of copying it.
 *
 * THE INVARIANT: an EMPTY `references` array is an answer — "this caller has no
 * foreign keys" — not a miss; only an ABSENT `references` falls through to
 * `relationships`. (`||` and `??` agree on every input the types permit; the
 * operator is not the point.)
 */
export function foreignKeyList(diagram: CodecDiagram): CodecRelationship[] {
  return diagram.references || diagram.relationships || [];
}

/**
 * A diagram guaranteed to carry `references`, whatever key its caller used.
 *
 * `exportSQL` normalises ONCE with this so the six ported generators can keep
 * reading `diagram.references` exactly as upstream wrote them.
 */
export function withForeignKeys(diagram: CodecDiagram): CodecDiagram & HasReferences {
  return { ...diagram, references: foreignKeyList(diagram) };
}

export function parseDefault(
  field: { default: string; type: string },
  database: string = DB.GENERIC,
): string {
  if (
    isFunction(field.default) ||
    isKeyword(field.default) ||
    !typeMeta(database, field.type).hasQuotes
  ) {
    return field.default;
  }

  return `'${escapeQuotes(field.default)}'`;
}

export function escapeQuotes(str: string): string {
  return str.replace(/[']/g, "'$&");
}

export function exportFieldComment(comment: string): string {
  if (comment === "") {
    return "";
  }

  return comment
    .split("\n")
    .map((commentLine) => `\t-- ${commentLine}\n`)
    .join("");
}

/**
 * SQLite/generic inline FOREIGN KEY clauses for `table`.
 *
 * Reads the relationship list through `foreignKeyList`, so a caller may hand it
 * either key (`references` wins).
 *
 * A DANGLING relationship — one naming a table or field that is not in the
 * diagram — is SKIPPED, which is what the five ALTER-TABLE dialects have always
 * done (`if (!startTable || !endTable) return null`). This used to dereference
 * the end table unguarded and throw instead, so `export_sql` could fail for
 * SQLite alone on a diagram the others exported fine.
 */
export function getInlineFK(table: CodecTable, obj: CodecDiagram): string {
  const fks: string[] = [];
  foreignKeyList(obj).forEach((r) => {
    if (r.startTableId !== table.id) return;

    const startField = table.fields.find((f) => f.id === r.startFieldId);
    const endTable = obj.tables.find((t) => t.id === r.endTableId);
    const endField = endTable?.fields.find((f) => f.id === r.endFieldId);

    if (!startField || !endTable || !endField) return;

    fks.push(
      `\tFOREIGN KEY ("${startField.name}") REFERENCES "${endTable.name}"("${endField.name}")\n\tON UPDATE ${r.updateConstraint.toUpperCase()} ON DELETE ${r.deleteConstraint.toUpperCase()}`,
    );
  });
  return fks.join(",\n");
}
