import mysqlImage from "../assets/mysql-icon.png";
import postgresImage from "../assets/postgres-icon.png";
import sqliteImage from "../assets/sqlite-icon.png";
import mariadbImage from "../assets/mariadb-icon.png";
import mssqlImage from "../assets/mssql-icon.png";
import oraclesqlImage from "../assets/oraclesql-icon.png";
import { dbCapabilities } from "@drawdb-mcp/diagram-core";
import i18n from "../i18n/i18n";
import { DB } from "./constants";

/**
 * The dialect table the GUI renders from: PRESENTATION here, CAPABILITIES from
 * the core.
 *
 * `hasEnums`/`hasTypes`/`hasArrays`/`hasUnsignedTypes` used to be declared per
 * entry in this file, which made it a second copy of facts the reducer also
 * reads (`applyAddEnum`, `applyAddType`, `applyImportDiagram`). They are spread
 * from `dbCapabilities` (packages/diagram-core/src/constants.ts) instead, which
 * is where that table was transcribed from this one — including the two entries
 * that look like oversights (`generic` has types but no enums; MySQL/MariaDB
 * have no first-class enums despite the ENUM column type). Values are
 * unchanged; the flags a dialect omitted are now explicitly `false` rather than
 * `undefined`, which every consumer already treated the same way.
 *
 * Names, icons, the i18n'd `generic` description and the `beta` marker stay
 * here: the core has no business holding an image import.
 *
 * The Proxy default is UNCHANGED and still load-bearing — an unknown `database`
 * answers `{}`, so `databases[x].hasEnums` is falsy instead of throwing (same
 * degradation as the core's `capabilitiesOf`).
 */
export const databases = new Proxy(
  {
    [DB.MYSQL]: {
      name: "MySQL",
      label: DB.MYSQL,
      image: mysqlImage,
      ...dbCapabilities[DB.MYSQL],
    },
    [DB.POSTGRES]: {
      name: "PostgreSQL",
      label: DB.POSTGRES,
      image: postgresImage,
      ...dbCapabilities[DB.POSTGRES],
    },
    [DB.SQLITE]: {
      name: "SQLite",
      label: DB.SQLITE,
      image: sqliteImage,
      ...dbCapabilities[DB.SQLITE],
    },
    [DB.MARIADB]: {
      name: "MariaDB",
      label: DB.MARIADB,
      image: mariadbImage,
      ...dbCapabilities[DB.MARIADB],
    },
    [DB.MSSQL]: {
      name: "MSSQL",
      label: DB.MSSQL,
      image: mssqlImage,
      ...dbCapabilities[DB.MSSQL],
    },
    [DB.ORACLESQL]: {
      name: "Oracle SQL",
      label: DB.ORACLESQL,
      image: oraclesqlImage,
      beta: true,
      ...dbCapabilities[DB.ORACLESQL],
    },
    [DB.GENERIC]: {
      name: i18n.t("generic"),
      label: DB.GENERIC,
      image: null,
      description: i18n.t("generic_description"),
      ...dbCapabilities[DB.GENERIC],
    },
  },
  { get: (target, prop) => (prop in target ? target[prop] : {}) },
);
