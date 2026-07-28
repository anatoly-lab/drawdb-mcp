// MOVED from `apps/gui/src/utils/exportSQL/mysql.js` (chunk 3).
// Body unchanged; edits are type annotations, `dbToTypes[db][t]` ->
// `typeMeta(db, t)` and `!` where strict indexing needs it (identical JS).

import { DB } from "../../constants.js";
import { typeMeta } from "../../data/datatypes.js";
import type { CodecDiagram, TypedField, HasReferences } from "../types.js";
import { escapeQuotes, parseDefault } from "./shared.js";

function parseType(field: TypedField): string {
  let res = field.type;

  if (field.type === "SET" || field.type === "ENUM") {
    res += `${field.values ? "(" + field.values!.map((value) => "'" + value + "'").join(", ") + ")" : ""}`;
  }

  if (typeMeta(DB.MYSQL, field.type).isSized || typeMeta(DB.MYSQL, field.type).hasPrecision) {
    res += `${field.size && field.size !== "" ? "(" + field.size + ")" : ""}`;
  }

  return res;
}

export function toMySQL(diagram: CodecDiagram & HasReferences): string {
  return `${diagram.tables
    .map(
      (table) =>
        `CREATE TABLE IF NOT EXISTS \`${table.name}\` (\n${table.fields
          .map(
            (field) =>
              `\t\`${field.name}\` ${parseType(field)}${
                typeMeta(DB.MYSQL, field.type)?.signed && field.unsigned ? " UNSIGNED" : ""
              }${field.notNull ? " NOT NULL" : ""}${
                field.increment ? " AUTO_INCREMENT" : ""
              }${field.unique ? " UNIQUE" : ""}${
                field.default !== "" ? ` DEFAULT ${parseDefault(field, diagram.database)}` : ""
              }${
                field.check === "" || !typeMeta(diagram.database, field.type).hasCheck
                  ? ""
                  : ` CHECK(${field.check})`
              }${field.comment ? ` COMMENT '${escapeQuotes(field.comment)}'` : ""}`,
          )
          .join(",\n")}${
          table.fields.filter((f) => f.primary).length > 0
            ? `,\n\tPRIMARY KEY(${table.fields
                .filter((f) => f.primary)
                .map((f) => `\`${f.name}\``)
                .join(", ")})`
            : ""
        }\n)${table.comment ? ` COMMENT='${escapeQuotes(table.comment)}'` : ""};\n${`\n${table.indices
          .map(
            (i) =>
              `\nCREATE ${i.unique ? "UNIQUE " : ""}INDEX \`${
                i.name
              }\`\nON \`${table.name}\` (${i.fields.map((f) => `\`${f}\``).join(", ")});`,
          )
          .join("")}`}`,
    )
    .join("\n")}\n${diagram.references
    .map((r) => {
      const startTable = diagram.tables.find((t) => t.id === r.startTableId);
      const endTable = diagram.tables.find((t) => t.id === r.endTableId);

      if (!startTable || !endTable) return null;

      const startField = startTable.fields.find((f) => f.id === r.startFieldId);
      const endField = endTable.fields.find((f) => f.id === r.endFieldId);

      if (!startField || !endField) return null;

      return `ALTER TABLE \`${startTable.name}\`\nADD FOREIGN KEY(\`${startField.name}\`) REFERENCES \`${endTable.name}\`(\`${endField.name}\`)\nON UPDATE ${r.updateConstraint.toUpperCase()} ON DELETE ${r.deleteConstraint.toUpperCase()};`;
    })
    .filter((sql) => sql !== null)
    .join("\n")}`;
}
