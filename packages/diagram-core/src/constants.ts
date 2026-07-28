// Domain constants shared by the core and the GUI.
//
// SOURCE OF TRUTH: this file. `apps/gui/src/data/constants.js` re-exports the
// names below (chunk 3) instead of redeclaring them, so the two cannot drift.
// Everything that is purely presentational — Tailwind colour classes, `Tab`,
// `MODAL`, `ObjectType`, canvas grid metrics, ... — stays in the GUI.

export const DB = {
  MYSQL: "mysql",
  POSTGRES: "postgresql",
  MSSQL: "transactsql",
  SQLITE: "sqlite",
  MARIADB: "mariadb",
  ORACLESQL: "oraclesql",
  GENERIC: "generic",
} as const;

export type DatabaseId = (typeof DB)[keyof typeof DB];

export const Cardinality = {
  ONE_TO_ONE: "one_to_one",
  ONE_TO_MANY: "one_to_many",
  MANY_TO_ONE: "many_to_one",
} as const;

export const Constraint = {
  NONE: "No action",
  RESTRICT: "Restrict",
  CASCADE: "Cascade",
  SET_NULL: "Set null",
  SET_DEFAULT: "Set default",
} as const;

export const defaultBlue = "#175e7a";
export const defaultNoteTheme = "#fcf7ac";
export const noteWidth = 180;

/** Default note height (AreasContextProvider/NotesContextProvider literals). */
export const defaultNoteHeight = 88;

/** Default subject-area size (AreasContextProvider literals). */
export const defaultAreaWidth = 200;
export const defaultAreaHeight = 200;

// ----- table layout metrics -------------------------------------------------
// Needed here (not just in the GUI) because `arrangeTables` — the layout pass
// the DBML importer runs on every parsed diagram — measures table height with
// them. The GUI re-exports these and keeps the rest of its canvas metrics
// (`tableWidth`, `gridSize`, ...) to itself.

export const tableHeaderHeight = 50;
export const tableFieldHeight = 36;
export const tableColorStripHeight = 7;
