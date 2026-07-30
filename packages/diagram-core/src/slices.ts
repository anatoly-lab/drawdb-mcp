// Narrow state slices for the per-entity `apply*` functions.
//
// WHY: `applyOp` takes a whole `DiagramState`, but the GUI keeps that state
// SHARDED across independent React contexts (and independent `useState`
// slices inside them) — there is no single object to hand over, and
// fabricating one would be a lie about what each function reads.
//
// So every `apply*` function is generic over the SMALLEST slice it actually
// touches, verified against its body:
//
//   applyAddTable            database + tables
//   applyUpdateTable         tables
//   applyDeleteTable         tables + relationships   (cascade)
//   applyAddField            database + tables
//   applyUpdateField         database + tables
//   applyDeleteField         tables + relationships   (cascade)
//   applyAdd/Update/DeleteRelationship   relationships
//   applyAdd/Update/DeleteArea           areas
//   applyAdd/Update/DeleteNote           notes
//   applyAddEnum             enums + database?  (capability gate)
//   applyUpdate/DeleteEnum   enums
//   applyAddType             types + database?  (capability gate)
//   applyUpdate/DeleteType   types
//   applySetDatabase         database + enums?/types?  (capability gate)
//   applyImportDiagram       the whole DiagramState (it writes every slice)
//
// THE `?` SLICES ARE OPTIONAL MEMBERS (`Partial<...>`), not a typo. The three
// capability-gated functions can only judge what the caller has actually stated:
// the GUI shards its state across React contexts and calls them with `{ enums }`
// or `{ types }` alone, so "no database in the slice" means "no opinion" and
// keeps the pre-gate behaviour. A whole `DiagramState` always states everything
// and is always gated. See ./apply/enums.ts for the full rationale.
//
// Being GENERIC (`<S extends TablesSlice>` rather than `(state: TablesSlice)`)
// keeps `applyOp` unchanged: a full `DiagramState` satisfies every slice
// constraint and comes back out as a full `DiagramState`, so the reducer still
// composes while a GUI caller can pass `{ tables }` alone.

import type { DiagramState } from "./state.js";

export type DatabaseSlice = Pick<DiagramState, "database">;
export type TablesSlice = Pick<DiagramState, "tables">;
export type RelationshipsSlice = Pick<DiagramState, "relationships">;
export type AreasSlice = Pick<DiagramState, "areas">;
export type NotesSlice = Pick<DiagramState, "notes">;
export type EnumsSlice = Pick<DiagramState, "enums">;
export type TypesSlice = Pick<DiagramState, "types">;
