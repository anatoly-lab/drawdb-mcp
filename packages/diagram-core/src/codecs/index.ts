// The SQL/DBML codec layer.
//
// MOVED here in chunk 3 from `apps/gui/src/utils/{exportSQL,exportAs,importFrom}`
// so a headless caller (the planned backend state service) can export and
// import a diagram with no GUI running. The GUI now imports these from here;
// its remaining exporters — Mermaid and the HTML documentation page — stayed
// behind because both format through the GUI's i18n singleton.

export * from "./types.js";
export * from "./sql/index.js";
export * from "./dbml/index.js";
