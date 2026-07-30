// Entity zod schemas for the DrawDB remote-control wire protocol.
//
// THESE NOW LIVE IN `@drawdb-mcp/diagram-core` (packages/diagram-core/src/
// schemas.ts). This module is a pure re-export shim so the contract's public
// API is unchanged while the domain owns the shapes — the wire protocol and
// the domain model can no longer drift apart.
//
// Dependency direction: contract -> diagram-core, never the reverse. The
// re-exports are EXPLICIT (not `export *`) so nothing else from the domain
// package leaks into the contract's public surface.

export {
  // shared enums
  databaseSchema,
  cardinalitySchema,
  referentialConstraintSchema,
  // entities
  fieldSchema,
  tableSchema,
  relationshipSchema,
  areaSchema,
  noteSchema,
  enumSchema,
  typeFieldSchema,
  typeSchema,
  diagramSchema,
  diagramImportSchema,
  // update payloads
  tableUpdatesSchema,
  fieldUpdatesSchema,
  relationshipUpdatesSchema,
  areaUpdatesSchema,
  noteUpdatesSchema,
  enumUpdatesSchema,
  typeUpdatesSchema,
  // ops — the domain's mutation vocabulary, carried by the SERVER contract's
  // `submitOp` (see ./server/ops.contract.ts). Re-exported here so both
  // directions of the wire draw their shapes from one module.
  opSchema,
  parseOp,
} from "@drawdb-mcp/diagram-core";

export type {
  DrawDBCardinality,
  DrawDBReferentialConstraint,
  DrawDBField,
  DrawDBTable,
  DrawDBRelationship,
  DrawDBArea,
  DrawDBNote,
  DrawDBEnum,
  DrawDBTypeField,
  DrawDBType,
  DrawDBDiagram,
  DrawDBDiagramImport,
  Op,
  OpType,
} from "@drawdb-mcp/diagram-core";
