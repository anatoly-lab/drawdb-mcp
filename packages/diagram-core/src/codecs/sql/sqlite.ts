// MOVED from `apps/gui/src/utils/exportSQL/sqlite.js` (chunk 3).
// Body unchanged; edits are type annotations, `dbToTypes[db][t]` ->
// `typeMeta(db, t)` and `!` where strict indexing needs it (identical JS).

import { typeMeta } from "../../data/datatypes.js";
import type { CodecDiagram, HasReferences } from "../types.js";
import { exportFieldComment, getInlineFK, parseDefault } from "./shared.js";

// `HasReferences` comes from `getInlineFK`, which reads that key only.
export function toSqlite(diagram: CodecDiagram & HasReferences): string {
  return diagram.tables
    .map((table) => {
      const inlineFK = getInlineFK(table, diagram);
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
              .join(", ")})${inlineFK !== "" ? ",\n" : ""}`
          : ""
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
