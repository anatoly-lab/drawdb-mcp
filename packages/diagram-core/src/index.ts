// @drawdb-mcp/diagram-core — the framework-free domain layer for DrawDB
// diagram state.
//
// WHAT LIVES HERE: the entity zod schemas (the single source of truth the
// remote-control contract re-exports), the `DiagramState` shape, and a pure
// `applyOp(state, op)` reducer whose semantics mirror the GUI's React
// contexts + remote-control handlers 1:1 — including their quirks, which are
// annotated at each call site.
//
// ... the datatype tables every dialect is driven by, and the SQL/DBML codecs
// (chunk 3), so a headless caller can export/import a diagram.
//
// WHAT DOES NOT: React/NestJS anything, undo/redo (GUI-owned), i18n, and the
// GUI-only exporters that format through it (Mermaid, HTML documentation).
//
// Dependency direction: remote-control-contract -> diagram-core. Never the
// reverse.

export * from "./constants.js";
export * from "./clone.js";
export * from "./errors.js";
export * from "./schemas.js";
export * from "./deps.js";
export * from "./ops.js";
export * from "./slices.js";
export * from "./state.js";
export * from "./layout.js";
export * from "./apply/index.js";
export * from "./data/index.js";
export * from "./codecs/index.js";
