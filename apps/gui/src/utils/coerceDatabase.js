import { DATABASE_IDS } from "@drawdb-mcp/diagram-core";
import { DB } from "../data/constants";

const LEGAL = new Set(DATABASE_IDS);

/**
 * A stored `database` value, coerced to one this build can actually hold.
 *
 * Every load path used to spell this as `d.database || DB.GENERIC`, which covers
 * MISSING but not WRONG — and wrong is the case that exists in the wild. The id
 * set has changed over drawdb's life (`"mssql"` before it became `"transactsql"`,
 * and any hand-edited `.ddb`/gist can say anything at all), so a Dexie row, a
 * shared gist or an imported file can perfectly well name a dialect that is not
 * one of the seven.
 *
 * Two things break on such a value, and both are recent:
 *
 *   - the handshake OFFER is validated against the backend's state schema, where
 *     `database` is a `z.enum` of the seven ids. An illegal value fails
 *     `openDiagram` outright, which leaves the tab read-only and unable to swap
 *     documents (see ../sync/SyncBridge.jsx);
 *   - `databases[dbType]` is a plain object lookup — `resolveEnumsTypes` and
 *     Workspace's autosave both do `databases[database].hasEnums` — so an unknown
 *     key is a `TypeError` mid-load, not a graceful fallback.
 *
 * GENERIC is the right landing spot: it is the dialect that promises the least
 * (no enums, and the SQL exporter deliberately returns nothing for it), so a
 * document whose real dialect we cannot honour is presented as dialect-less
 * rather than silently reinterpreted as some neighbouring one. The user can pick
 * a real dialect afterwards; nothing is lost that was not already unreadable.
 *
 * @param {unknown} value the stored value — may be missing, null, or unknown.
 * @returns {string} `value` when it is one of the seven `DB` ids, else `DB.GENERIC`.
 */
export function coerceDatabase(value) {
  return LEGAL.has(value) ? value : DB.GENERIC;
}
