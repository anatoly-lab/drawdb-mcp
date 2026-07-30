// MOVED from `apps/gui/src/utils/exportSQL/sqlite.js` (chunk 3).
// Body unchanged; edits are type annotations, `dbToTypes[db][t]` ->
// `typeMeta(db, t)` and `!` where strict indexing needs it (identical JS).

import { typeMeta } from "../../data/datatypes.js";
import type { CodecDiagram } from "../types.js";
import { exportFieldComment, getInlineFK, parseDefault } from "./shared.js";

// Takes either relationship key: this generator never reads one itself, and
// `getInlineFK` resolves them through the shared `foreignKeyList` rule.
export function toSqlite(diagram: CodecDiagram): string {
  return diagram.tables
    .map((table) => {
      const inlineFK = getInlineFK(table, diagram);
      // The FK block needs a comma between it and whatever precedes it inside
      // the CREATE TABLE — the PRIMARY KEY clause when there is one, otherwise
      // the last column. UPSTREAM BUG FIXED: this separator used to be emitted
      // inside the PRIMARY KEY branch only, so a table with a foreign key and
      // no primary key ran the two together (`"author_id" INT\tFOREIGN KEY`),
      // which is not valid DDL.
      const inlineFKSeparator = inlineFK === "" ? "" : ",\n";
      return `${
        table.comment === "" ? "" : `/* ${table.comment} */\n`
      }CREATE TABLE IF NOT EXISTS "${table.name}" (\n${table.fields
        .map(
          (field) =>
            `${exportFieldComment(field.comment)}\t"${
              field.name
            }" ${field.type}${field.notNull ? " NOT NULL" : ""}${
              field.unique ? " UNIQUE" : ""
            }${field.default !== "" ? ` DEFAULT ${parseDefault(field, diagram.database)}` : ""}${
              field.check === "" || !typeMeta(diagram.database, field.type).hasCheck
                ? ""
                : ` CHECK(${field.check})`
            }`,
        )
        .join(",\n")}${
        table.fields.filter((f) => f.primary).length > 0
          ? `,\n\tPRIMARY KEY(${table.fields
              .filter((f) => f.primary)
              .map((f) => `"${f.name}"`)
              .join(", ")})${inlineFKSeparator}`
          : inlineFKSeparator
      }${inlineFK}\n);\n${table.indices
        .map(
          (i) =>
            `\nCREATE ${i.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS "${
              i.name
            }"\nON "${table.name}" (${i.fields.map((f) => `"${f}"`).join(", ")});`,
        )
        .join("\n")}`;
    })
    .join("\n");
}
