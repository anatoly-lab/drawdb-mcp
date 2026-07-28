// MOVED from `apps/gui/src/utils/exportSQL/index.js` (chunk 3).

import { DB } from "../../constants.js";
import type { CodecDiagram, HasReferences } from "../types.js";
import { toMariaDB } from "./mariadb.js";
import { toMSSQL } from "./mssql.js";
import { toMySQL } from "./mysql.js";
import { toOracleSQL } from "./oraclesql.js";
import { toPostgres } from "./postgres.js";
import { toSqlite } from "./sqlite.js";

/**
 * Render a diagram as DDL for its own `database`.
 *
 * `DB.GENERIC` (and any unknown value) returns the EMPTY STRING — documented
 * tool behaviour, not an error: a generic diagram has no dialect to target.
 * The GUI menu guards on this too (`if (database === DB.GENERIC) return;`).
 */
export function exportSQL(diagram: CodecDiagram): string {
  // LATENT UPSTREAM BUG, MADE EXPLICIT: every generator except `toPostgres`
  // reads `diagram.references` and only that key — it does not fall back to
  // `relationships`. That is SQLite, MySQL, MariaDB, MSSQL and Oracle (SQLite
  // reaches it through `getInlineFK`). The remote-control caller sends
  // `relationships`, so `export_sql` for those five throws today. This single
  // cast is where the unchecked assumption lives; the runtime behaviour is
  // unchanged (`undefined.forEach` still throws), and fixing it is not this
  // chunk's job.
  const withReferences = diagram as CodecDiagram & HasReferences;

  switch (diagram.database) {
    case DB.SQLITE:
      return toSqlite(withReferences);
    case DB.MYSQL:
      return toMySQL(withReferences);
    case DB.POSTGRES:
      return toPostgres(diagram);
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
export { escapeQuotes, exportFieldComment, getInlineFK, parseDefault } from "./shared.js";
