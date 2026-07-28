// MOVED from `apps/gui/src/utils/exportSQL/mssql.js` (chunk 3).
// Body unchanged; edits are type annotations, `dbToTypes[db][t]` ->
// `typeMeta(db, t)` and `!` where strict indexing needs it (identical JS).

import { DB } from "../../constants.js";
import { typeMeta } from "../../data/datatypes.js";
import type { CodecDiagram, HasReferences } from "../types.js";
import { escapeQuotes, parseDefault } from "./shared.js";

function generateAddExtendedPropertySQL(
  value: string,
  level1name: string,
  level2name: string | null = null,
): string {
  if (!value || value.trim() === "") {
    return "";
  }
  const escapedValue = escapeQuotes(value.replace(/\n/g, " "));
  const escapedTableName = escapeQuotes(level1name);

  if (level2name) {
    const escapedColumnName = escapeQuotes(level2name);
    return `
EXEC sys.sp_addextendedproperty
    @name=N'MS_Description', @value=N'${escapedValue}',
    @level0type=N'SCHEMA',@level0name=N'dbo',
    @level1type=N'TABLE',@level1name=N'${escapedTableName}',
    @level2type=N'COLUMN',@level2name=N'${escapedColumnName}';
GO
`;
  } else {
    return `
EXEC sys.sp_addextendedproperty
    @name=N'MS_Description', @value=N'${escapedValue}',
    @level0type=N'SCHEMA',@level0name=N'dbo',
    @level1type=N'TABLE',@level1name=N'${escapedTableName}';
GO
`;
  }
}

export function toMSSQL(diagram: CodecDiagram & HasReferences): string {
  const tablesSql = diagram.tables
    .map((table) => {
      const fieldsSql = table.fields
        .map((field) => {
          const typeMetaData = typeMeta(DB.MSSQL, field.type.toUpperCase());
          const isSized = typeMetaData.isSized || typeMetaData.hasPrecision;

          return `\t[${field.name}] ${field.type}${field.size && isSized ? `(${field.size})` : ""}${
            field.notNull ? " NOT NULL" : ""
          }${field.increment ? " IDENTITY" : ""}${field.unique ? " UNIQUE" : ""}${
            field.default !== "" ? ` DEFAULT ${parseDefault(field, diagram.database)}` : ""
          }${
            field.check === "" || !typeMeta(diagram.database, field.type).hasCheck
              ? ""
              : ` CHECK(${field.check})`
          }`;
        })
        .join(",\n");

      const primaryKeys = table.fields.filter((f) => f.primary);
      const primaryKeySql =
        primaryKeys.length > 0
          ? `,\n\tPRIMARY KEY(${primaryKeys.map((f) => `[${f.name}]`).join(", ")})`
          : "";

      const createTableSql = `CREATE TABLE [${table.name}] (\n${fieldsSql}${primaryKeySql}\n);\nGO\n`;

      const tableCommentSql = generateAddExtendedPropertySQL(table.comment, table.name);

      const columnCommentsSql = table.fields
        .map((field) => generateAddExtendedPropertySQL(field.comment, table.name, field.name))
        .join("");

      const indicesSql = table.indices
        .map(
          (i) =>
            `\nCREATE ${i.unique ? "UNIQUE " : ""}INDEX [${i.name}]\nON [${table.name}] (${i.fields
              .map((f) => `[${f}]`)
              .join(", ")});\nGO\n`,
        )
        .join("");

      return `${createTableSql}${tableCommentSql}${columnCommentsSql}${indicesSql}`;
    })
    .join("\n");

  const referencesSql = diagram.references
    .map((r) => {
      const startTable = diagram.tables.find((t) => t.id === r.startTableId);
      const endTable = diagram.tables.find((t) => t.id === r.endTableId);

      if (!startTable || !endTable) return "";

      const startField = startTable.fields.find((f) => f.id === r.startFieldId);
      const endField = endTable.fields.find((f) => f.id === r.endFieldId);

      if (!startField || !endField) return "";

      return `\nALTER TABLE [${startTable.name}]
ADD FOREIGN KEY([${startField.name}])
REFERENCES [${endTable.name}]([${endField.name}])
ON UPDATE ${r.updateConstraint.toUpperCase()} ON DELETE ${r.deleteConstraint.toUpperCase()};
GO`;
    })
    .join("");

  return `${tablesSql}\n${referencesSql}`;
}
