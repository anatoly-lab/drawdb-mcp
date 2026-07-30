// MOVED from `apps/gui/src/utils/exportSQL/index.js` (chunk 3).

import { DB } from "../../constants.js";
import type { CodecDiagram } from "../types.js";
import { toMariaDB } from "./mariadb.js";
import { toMSSQL } from "./mssql.js";
import { toMySQL } from "./mysql.js";
import { toOracleSQL } from "./oraclesql.js";
import { toPostgres } from "./postgres.js";
import { withForeignKeys } from "./shared.js";
import { toSqlite } from "./sqlite.js";

/**
 * Render a diagram as DDL for its own `database`.
 *
 * `DB.GENERIC` (and any unknown value) returns the EMPTY STRING — documented
 * tool behaviour, not an error: a generic diagram has no dialect to target.
 * The GUI menu guards on this too (`if (database === DB.GENERIC) return;`).
 *
 * Accepts EITHER relationship key. The five non-postgres generators were ported
 * from upstream reading `diagram.references` and nothing else, which is why
 * `export_sql` used to throw for them over the remote control (that caller
 * sends `relationships`). Rather than teach five generators the same fallback,
 * the list is normalised HERE, once, by `withForeignKeys` — one rule, applied
 * before dispatch, with `references` winning wherever a caller provides it
 * (`toPostgres`'s long-standing behaviour, including its treatment of an empty
 * array as an answer rather than a miss).
 */
export function exportSQL(diagram: CodecDiagram): string {
  const withReferences = withForeignKeys(diagram);

  switch (diagram.database) {
    case DB.SQLITE:
      return toSqlite(withReferences);
    case DB.MYSQL:
      return toMySQL(withReferences);
    case DB.POSTGRES:
      return toPostgres(withReferences);
    case DB.MARIADB:
      return toMariaDB(withReferences);
    case DB.MSSQL:
      return toMSSQL(withReferences);
    case DB.ORACLESQL:
      return toOracleSQL(withReferences);
    default:
      return "";
  }
}

export { toMariaDB } from "./mariadb.js";
export { toMSSQL } from "./mssql.js";
export { toMySQL } from "./mysql.js";
export { toOracleSQL } from "./oraclesql.js";
export { toPostgres } from "./postgres.js";
export { toSqlite } from "./sqlite.js";
export {
  generateSchema,
  getJsonType,
  getSQLiteType,
  getTypeString,
  jsonToMariaDB,
  jsonToMySQL,
  jsonToOracleSQL,
  jsonToPostgreSQL,
  jsonToSQLite,
  jsonToSQLServer,
} from "./generic.js";
export {
  escapeQuotes,
  exportFieldComment,
  foreignKeyList,
  getInlineFK,
  parseDefault,
  withForeignKeys,
} from "./shared.js";
