// MOVED from `apps/gui/src/utils/exportSQL/shared.js` (chunk 3).
// Bodies unchanged; the only edits are type annotations and the
// `dbToTypes[db][t]` -> `typeMeta(db, t)` swap (see data/datatypes.ts).

import { DB } from "../../constants.js";
import { typeMeta } from "../../data/datatypes.js";
import { isFunction, isKeyword } from "../../data/sql-literals.js";
import type { CodecDiagram, CodecTable, HasReferences } from "../types.js";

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
 * QUIRK PRESERVED: reads `obj.references` only (never `relationships`) — hence
 * the `HasReferences` requirement — and dereferences the end table without a
 * guard, so a dangling relationship throws, exactly as before.
 */
export function getInlineFK(table: CodecTable, obj: CodecDiagram & HasReferences): string {
  const fks: string[] = [];
  obj.references.forEach((r) => {
    if (r.startTableId === table.id) {
      fks.push(
        `\tFOREIGN KEY ("${table.fields.find((f) => f.id === r.startFieldId)?.name}") REFERENCES "${
          obj.tables.find((t) => t.id === r.endTableId)?.name
        }"("${
          obj.tables.find((t) => t.id === r.endTableId)!.fields.find((f) => f.id === r.endFieldId)
            ?.name
        }")\n\tON UPDATE ${r.updateConstraint.toUpperCase()} ON DELETE ${r.deleteConstraint.toUpperCase()}`,
      );
    }
  });
  return fks.join(",\n");
}
