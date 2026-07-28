/**
 * What "can this tab be edited right now?" means, as a pure function.
 *
 * Since chunk 5 phase 3 the BACKEND owns the active diagram and this tab is an
 * optimistic client of it. That inverts the meaning of "not connected": a tab
 * that is editing while it cannot submit is not working offline, it is
 * DIVERGING from the document of record. Chunk 6 answers that with A-strict —
 * the editor is read-only unless the tab is fully synced.
 *
 * ## The window this module exists for
 *
 * The dangerous state is not the obvious one (socket down); it is the boot
 * window between "socket open" and "handshake finished". In that window
 * `submitOp` already drops silently (no transport is installed until the
 * handshake resolves — see ./SyncBridge.jsx), so a local edit made there is
 * applied to the editor and NEVER reaches the backend. Worse, the handshake
 * that follows either adopts the server's document over it or offers a
 * document that no longer matches what was offered. Both lose the edit
 * quietly. `connected` is therefore NOT enough to be editable; only
 * `connected && handshakeDone` is.
 *
 * ## Standalone is untouched, by construction
 *
 * With remote control disabled (`enabled: false`) this returns `standalone`
 * for every input, and `standalone` is editable. The public drawdb build gets
 * no banner, no guard, no behaviour change — the `enabled` branch is the first
 * one here so nothing downstream has to remember that.
 *
 * Kept pure and separate from `SyncBridge` for the same reason as
 * ./handshake.js: it is a small branch whose failure mode is invisible (an
 * editor that silently ignores edits, or one that lets them diverge), so it
 * should be assertable without a mounted React tree and a live socket.
 */

/** Remote control is off: ordinary standalone drawdb. Always editable. */
export const SYNC_STANDALONE = "standalone";
/** Booting: connecting, or connected but the handshake has not finished. */
export const SYNC_CONNECTING = "connecting";
/** Socket lost after having been up; the library is retrying. */
export const SYNC_DISCONNECTED = "disconnected";
/** Close code 4005 — another tab took the connection. Terminal. */
export const SYNC_KICKED = "kicked";
/** Connected AND handshaken: the tab is a live view of the backend document. */
export const SYNC_SYNCED = "synced";

/**
 * @param enabled       is remote control compiled in / turned on for this tab?
 * @param connection    the `@orpc-ws/client` connection status:
 *                      `connecting` | `connected` | `disconnected` | `kicked`.
 * @param handshakeDone has `openDiagram` resolved and the transport been
 *                      installed for THIS connection?
 * @param everConnected has this tab ever reached `connected`?
 * @returns one of the `SYNC_*` constants.
 */
export function deriveSyncStatus({ enabled, connection, handshakeDone, everConnected }) {
  if (!enabled) return SYNC_STANDALONE;
  // Terminal and distinct: the library will not retry, so "reconnecting" would
  // be a lie and the user has to reload to take control back.
  if (connection === "kicked") return SYNC_KICKED;
  if (connection === "connected") {
    return handshakeDone ? SYNC_SYNCED : SYNC_CONNECTING;
  }
  // A drop BEFORE the first successful connect is still boot, not a
  // reconnect: the library reports `disconnected` between retry attempts, and
  // telling a user who has never been connected that we are "reconnecting"
  // describes a session that never existed. Both states are read-only, so this
  // only ever changes which banner is shown.
  if (connection === "disconnected" && everConnected) return SYNC_DISCONNECTED;
  return SYNC_CONNECTING;
}

/**
 * The single place that says which statuses accept local edits. Deliberately a
 * whitelist: a status this module does not know about is not editable.
 */
export function isEditable(status) {
  return status === SYNC_STANDALONE || status === SYNC_SYNCED;
}
