// The datatype tables MOVED to @drawdb-mcp/diagram-core (chunk 3) — the
// SQL/DBML codecs are driven by them on nearly every line and had to become
// runnable without a GUI. This file is now a re-export shim so the components
// that read `dbToTypes` keep their import path.
//
// ONE DIFFERENCE from before the move: a descriptor's `color` is a semantic
// TOKEN ("int", "string", ...), not a Tailwind class. Render it through
// `typeColorClass` from ./constants.
export {
  defaultTypes,
  mysqlTypes,
  postgresTypes,
  sqliteTypes,
  mssqlTypes,
  oraclesqlTypes,
  mariadbTypes,
  mariadbTypesBase,
  dbToTypes,
  typeMeta,
} from "@drawdb-mcp/diagram-core";
