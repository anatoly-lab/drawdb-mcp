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

/** Every legal `database` value, in `DB` declaration order. */
export const DATABASE_IDS = Object.values(DB) as readonly DatabaseId[];

// ----- per-dialect capabilities ---------------------------------------------

/**
 * What a dialect can HOLD — the domain half of the GUI's `databases` table
 * (apps/gui/src/data/databases.js), which also carries icons, i18n names and
 * the `beta` flag and therefore stays GUI-side.
 *
 * The flags are transcribed from that table VERBATIM, including the two that
 * look like oversights:
 *   - `generic` has types but NOT enums (upstream declares only `hasTypes`);
 *   - `mysql`/`mariadb` have no enums either, even though both have an `ENUM`
 *     column type — drawdb models enums as first-class PostgreSQL objects, not
 *     as inline column types.
 * Neither is "fixed" here: `databases.js` drives what the GUI renders (the side
 * panel's Enums/Types tabs) and what its autosave persists, so a capability the
 * core allows while the GUI hides it produces an entity the user can neither
 * see nor delete — which is the exact ghost the enum/type gate exists to stop.
 *
 * Only `hasEnums`/`hasTypes` are read by the reducer (./apply/enums.ts,
 * ./apply/types.ts, ./apply/diagram.ts). `hasArrays` and `hasUnsignedTypes` are
 * here for COMPLETENESS, so the GUI can eventually re-export this table instead
 * of keeping a second copy of the same facts; a table with only half the flags
 * would force it to keep both.
 */
export interface DatabaseCapabilities {
  /** First-class enum objects (the `enums` collection). PostgreSQL only. */
  hasEnums: boolean;
  /** Composite/custom type objects (the `types` collection). */
  hasTypes: boolean;
  /** Array column types. */
  hasArrays: boolean;
  /** The `UNSIGNED` numeric column modifier. */
  hasUnsignedTypes: boolean;
}

export const dbCapabilities: Readonly<Record<DatabaseId, DatabaseCapabilities>> = {
  [DB.MYSQL]: { hasEnums: false, hasTypes: false, hasArrays: false, hasUnsignedTypes: true },
  [DB.POSTGRES]: { hasEnums: true, hasTypes: true, hasArrays: true, hasUnsignedTypes: false },
  [DB.MSSQL]: { hasEnums: false, hasTypes: false, hasArrays: false, hasUnsignedTypes: false },
  [DB.SQLITE]: { hasEnums: false, hasTypes: false, hasArrays: false, hasUnsignedTypes: false },
  [DB.MARIADB]: { hasEnums: false, hasTypes: false, hasArrays: false, hasUnsignedTypes: true },
  [DB.ORACLESQL]: { hasEnums: false, hasTypes: false, hasArrays: false, hasUnsignedTypes: false },
  [DB.GENERIC]: { hasEnums: false, hasTypes: true, hasArrays: false, hasUnsignedTypes: false },
};

const NO_CAPABILITIES: DatabaseCapabilities = {
  hasEnums: false,
  hasTypes: false,
  hasArrays: false,
  hasUnsignedTypes: false,
};

/**
 * Capabilities of a database id that may be anything at all.
 *
 * An UNKNOWN id answers "no" to everything, exactly like the GUI table's Proxy
 * (`prop in target ? target[prop] : {}`) — so a state that predates the
 * `databaseSchema` tightening, or one that reached the store through a client
 * handshake, degrades to "supports nothing" instead of throwing.
 */
export function capabilitiesOf(database: string | undefined): DatabaseCapabilities {
  return dbCapabilities[database as DatabaseId] ?? NO_CAPABILITIES;
}

/** Does `database` model enums as first-class objects? */
export function supportsEnums(database: string | undefined): boolean {
  return capabilitiesOf(database).hasEnums;
}

/** Does `database` model composite/custom types as first-class objects? */
export function supportsTypes(database: string | undefined): boolean {
  return capabilitiesOf(database).hasTypes;
}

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
