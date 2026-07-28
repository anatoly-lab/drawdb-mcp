// MOVED from `apps/gui/src/utils/diagramCore.js` (chunk 3): once `dbToTypes`
// lives in the core, so can the one function that reads it on the mutation
// path. The GUI's `withTypeDefaults` is now a re-export of this.

import { dbToTypes } from "./datatypes.js";

/**
 * Backfill type-driven defaults on a field created/retyped through the MCP
 * layer, mirroring what the GUI does in TableField.jsx on type change.
 *
 * The GUI sets `size` from the datatype's `defaultSize` whenever a field's
 * type is chosen; MCP-created fields skip that path, leaving VARCHAR (and
 * other sized types) with `size === undefined`. That trips the GUI validator
 * (checkDefault: `field.default.length <= field.size`) and can emit invalid
 * DDL for MySQL/MariaDB.
 *
 * Only `defaultSize` is backfilled, and only when the caller did not provide a
 * usable size. If the type isn't found for the current database, the field is
 * returned untouched (no crash). Type keys are uppercase, matching the GUI.
 *
 * This is the intended `applyFieldTypeDefaults` dependency (see deps.ts). It
 * is NOT the default: `resolveDeps` keeps the identity function so that
 * GUI-internal mutations (the type picker already writes `size`, and the
 * enum/type rename cascades pass a user-chosen name as the type) behave
 * exactly as they always have. Only the remote-control path injects this.
 *
 * GENERIC because callers hand it BOTH a complete field (addField) and a
 * partial `updates` object (updateField), and expect the same shape back.
 */
export function withTypeDefaults<T extends { type?: string }>(field: T, database: string): T {
  if (!field || typeof field.type !== "string") return field;
  const typeInfo = dbToTypes[database] && dbToTypes[database]![field.type];
  if (!typeInfo) return field;

  // `size` is not on the generic constraint (the core's field type is loose by
  // design); read it structurally.
  const size = (field as { size?: unknown }).size;
  const hasSize = size !== undefined && size !== null && size !== "";
  if (typeInfo.defaultSize !== undefined && !hasSize) {
    return { ...field, size: typeInfo.defaultSize };
  }
  return field;
}
