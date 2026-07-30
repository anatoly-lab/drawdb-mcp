// Domain constants live in @drawdb-mcp/diagram-core and are RE-EXPORTED here
// so the ~60 files that already import from "data/constants" keep working and
// the two copies cannot drift (chunk 3). Everything below the re-export is
// GUI-only: Tailwind classes, canvas metrics and UI enums.
export {
  DB,
  Cardinality,
  Constraint,
  defaultBlue,
  defaultNoteTheme,
  noteWidth,
  tableHeaderHeight,
  tableFieldHeight,
  tableColorStripHeight,
} from "@drawdb-mcp/diagram-core";

/**
 * The name a diagram carries until the user renames it.
 *
 * DELIBERATELY NOT TRANSLATED, and there is no `untitled` key in the locales to
 * translate it with. This is not a label — it is the document's NAME: it is
 * written to `db.diagrams.name`, offered to the backend, shown in Open/Templates
 * lists and used to build export filenames. An i18n'd default would make the
 * stored name depend on the language the tab happened to be in when the row was
 * created, so a diagram would appear to rename itself when the language changed.
 *
 * It lives here because three places minted it independently — and in two
 * spellings ("Untitled diagram" among them): ../components/Workspace.jsx's
 * initial title, ControlPanel's delete-diagram reset, and `newDiagramRecord`
 * (./newDiagram.js).
 */
export const DEFAULT_DIAGRAM_NAME = "Untitled Diagram";

export const noteRadius = 3;
export const noteFold = 24;
export const darkBgTheme = "#16161A";
export const stringColor = "text-orange-500";
export const intColor = "text-yellow-500";
export const decimalColor = "text-lime-500";
export const booleanColor = "text-violet-500";
export const binaryColor = "text-emerald-500";
export const enumSetColor = "text-sky-500";
export const documentColor = "text-indigo-500";
export const networkIdColor = "text-rose-500";
export const geometricColor = "text-fuchsia-500";
export const vectorColor = "text-slate-500";
export const otherColor = "text-zinc-500";
export const dateColor = "text-cyan-500";
export const tableWidth = 220;
export const gridSize = 24;
export const gridCircleRadius = 0.85;
export const pngExportPixelRatio = 4;
export const minAreaSize = 120;

/**
 * Datatype colour token (see the core's `type-colors`) -> Tailwind class.
 *
 * The datatype tables moved into the core, so their `color` is now a semantic
 * token instead of a class name; this is where the rendering decision comes
 * back. `EditorCanvas/Table.jsx` is the only consumer.
 */
const typeColorClasses = {
  string: stringColor,
  int: intColor,
  decimal: decimalColor,
  boolean: booleanColor,
  binary: binaryColor,
  enumSet: enumSetColor,
  document: documentColor,
  networkId: networkIdColor,
  geometric: geometricColor,
  vector: vectorColor,
  other: otherColor,
  date: dateColor,
};

export function typeColorClass(token) {
  return typeColorClasses[token];
}

export const Tab = {
  TABLES: "1",
  RELATIONSHIPS: "2",
  AREAS: "3",
  NOTES: "4",
  TYPES: "5",
  ENUMS: "6",
};

export const ObjectType = {
  NONE: 0,
  TABLE: 1,
  AREA: 2,
  NOTE: 3,
  RELATIONSHIP: 4,
  TYPE: 5,
  ENUM: 6,
};

export const Action = {
  ADD: 0,
  MOVE: 1,
  DELETE: 2,
  EDIT: 3,
};

export const State = {
  NONE: 0,
  SAVING: 1,
  SAVED: 2,
  LOADING: 3,
  ERROR: 4,
  FAILED_TO_LOAD: 5,
};

export const MODAL = {
  NONE: 0,
  IMG: 1,
  CODE: 2,
  IMPORT: 3,
  RENAME: 4,
  OPEN: 5,
  SAVEAS: 6,
  NEW: 7,
  IMPORT_SRC: 8,
  TABLE_WIDTH: 9,
  LANGUAGE: 10,
  SHARE: 11,
};

export const STATUS = {
  NONE: 0,
  WARNING: 1,
  ERROR: 2,
  OK: 3,
};

export const SIDESHEET = {
  NONE: 0,
  TODO: 1,
  TIMELINE: 2,
  VERSIONS: 3,
};

export const IMPORT_FROM = {
  JSON: 0,
  DBML: 1,
};
