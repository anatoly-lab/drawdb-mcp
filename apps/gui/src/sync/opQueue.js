/**
 * The GUI's outbound op queue: an ordered buffer, a coalescer and a
 * single-flight sender for `submitOp`.
 *
 * FRAMEWORK-FREE ON PURPOSE. Nothing here touches React. The contexts call
 * `submitOp` from plain event-handler code, `SyncBridge` owns the wiring
 * (`setTransport` / `setGeneration` / `reset` / `onError`), and the whole
 * module is a module-level singleton because there is exactly one socket and
 * exactly one document per tab.
 *
 * ## Why a queue at all
 *
 * `submitOp` applies ONE op to the backend's authoritative state, and the
 * backend applies ops in arrival order. Two properties follow, and both are
 * this module's job:
 *
 *   - ORDER. `deleteTable` after `addTable` must not overtake it. So exactly
 *     one call is in flight at a time (single flight) and the buffer is FIFO.
 *   - VOLUME. Dragging a table fires `updateTable` per pointer-move frame.
 *     Shipping each one would flood the socket with states nobody will ever
 *     observe, so consecutive updates to the SAME entity are merged.
 *
 * ## Coalescing rules
 *
 * Only the seven `update*` ops coalesce, keyed by op type + entity
 * (`updateTable:<id>`, `updateField:<tableId>:<fieldId>`, ...): they are
 * last-write-wins partial merges, so `{...prev.updates, ...next.updates}` is
 * exactly what the backend would have computed from the two ops in sequence.
 *
 * A merge SCANS BACKWARDS and is legal only while every op it walks past is
 * itself coalescable with a DIFFERENT key. That is the precise condition under
 * which moving the later update earlier changes nothing: updates to different
 * entities commute, but an `addField` or a `deleteTable` in between does not,
 * and hopping over it would reorder the user's edit. Hitting a
 * non-coalescable op therefore stops the scan and the new op is appended.
 *
 * Non-coalescable ops (`add*`, `delete*`, `setDatabase`, `importDiagram`)
 * FLUSH IMMEDIATELY — they are discrete user intentions, and delaying them
 * only widens the window in which the shadow is wrong.
 *
 * ## Timers
 *
 * `DEBOUNCE_MS` is a TRAILING debounce (quiet-for-120ms => send), and
 * `MAX_WAIT_MS` caps how long a continuous stream of updates can starve the
 * buffer — a drag that never pauses still ships every 750ms.
 *
 * ## Failure
 *
 * A failed submit CLEARS THE BUFFER. Once one op is rejected, everything
 * queued behind it was computed against a state the backend does not have, so
 * sending the rest would pile divergence on divergence. The queue reports the
 * failure and the owner (`SyncBridge`) resyncs from the backend instead.
 *
 * ## Disconnected
 *
 * Ops submitted with no transport are DROPPED SILENTLY — no buffering, no
 * toast, no console noise. Offline editing UX ("A-strict") is chunk 6; until
 * then a disconnected GUI simply does not shadow, which is the honest
 * behaviour rather than a queue that replays stale ops minutes later.
 */

import { ORPCError } from "@orpc/client";

import { isRemoteOrigin } from "./remoteOrigin";

/** Trailing debounce for coalescable ops. */
export const DEBOUNCE_MS = 120;
/** Hard cap on how long a continuous update stream can delay a flush. */
export const MAX_WAIT_MS = 750;
/** Per-call abort deadline. */
export const CALL_TIMEOUT_MS = 10_000;

const COALESCABLE_OPS = new Set([
  "updateTable",
  "updateField",
  "updateRelationship",
  "updateArea",
  "updateNote",
  "updateEnum",
  "updateType",
]);

/**
 * The merge key for an op, or `null` when the op does not coalesce.
 * `updateField` is keyed by BOTH ids: field ids are only unique within their
 * table.
 */
function coalesceKey(op) {
  if (!COALESCABLE_OPS.has(op.type)) return null;
  if (op.type === "updateField") return `updateField:${op.tableId}:${op.fieldId}`;
  return `${op.type}:${op.id}`;
}

let buffer = [];
let transport = null;
/**
 * Bumped by EVERY `setTransport` call, including the ones that install `null`.
 *
 * It exists so a caller that TEMPORARILY removes the transport can tell, when
 * it comes to put it back, whether anyone else touched it in the meantime — the
 * repair in `SyncBridge` does exactly that, and restoring a transport the
 * connection effect has since replaced (or nulled) would resurrect a dead
 * socket. A counter rather than an identity check because "installed null, then
 * installed the same rpc again" is a real sequence and must not read as
 * "untouched".
 */
let transportEpoch = 0;
let generation = null;
/**
 * Bumped by `reset()`. Everything below that outlives an `await` is keyed on
 * it, so a reset both invalidates the in-flight send's outcome AND releases
 * the drain loop / in-flight flag — otherwise a call that never settles (a
 * socket that dies without rejecting its pending RPCs) would wedge the queue
 * for the rest of the session, and the reconnect's fresh ops would never move.
 */
let epoch = 0;
/** The epoch whose drain loop is running, or `null`. */
let drainingEpoch = null;
/** The epoch whose call is on the wire, or `null`. */
let inFlightEpoch = null;
/** Abort handle for the call on the wire, so `reset()` can cancel it. */
let inFlightAbort = null;
let debounceTimer = null;
let maxWaitTimer = null;
const errorListeners = new Set();

function clearTimers() {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (maxWaitTimer !== null) {
    clearTimeout(maxWaitTimer);
    maxWaitTimer = null;
  }
}

function schedule() {
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(flush, DEBOUNCE_MS);
  // Armed once per burst, never re-armed on each op — that is what makes it a
  // ceiling rather than a second debounce.
  if (maxWaitTimer === null) maxWaitTimer = setTimeout(flush, MAX_WAIT_MS);
}

function flush() {
  clearTimers();
  void drain();
}

/**
 * Merge `op` into the newest compatible entry, or report that it cannot be
 * merged. See the coalescing rules in the module header.
 */
function mergeInto(key, op) {
  // Never touch `buffer[0]` while it is on the wire: it has already been
  // serialised and the backend will apply the version it received.
  const floor = inFlightEpoch === epoch ? 1 : 0;
  for (let i = buffer.length - 1; i >= floor; i -= 1) {
    const entry = buffer[i];
    if (entry.key === key) {
      buffer[i] = {
        key,
        op: { ...entry.op, updates: { ...entry.op.updates, ...op.updates } },
      };
      return true;
    }
    // A non-coalescable op between the two updates: merging would reorder the
    // user's edits past it.
    if (entry.key === null) return false;
  }
  return false;
}

function classify(error, timedOut) {
  if (timedOut) return "transport";
  // NAME-MATCHED, not `instanceof`: `LinkNotReadyError` is exported from
  // `@orpc-ws/client`, whose dual ESM/CJS build can be loaded twice, and the
  // library documents `name` as the stable discriminator for exactly this
  // reason. `AbortError`/`TimeoutError` cover an aborted or expired call.
  const name = error?.name;
  if (name === "LinkNotReadyError" || name === "AbortError" || name === "TimeoutError") {
    return "transport";
  }
  if (error instanceof ORPCError && (error.code === "BAD_REQUEST" || error.code === "NOT_FOUND")) {
    // The backend REJECTED the op: a duplicate id, an unknown entity, a bad
    // area index. The shadow has diverged and only a pull fixes it.
    return "application";
  }
  // Everything else — a socket-close rejection, an INTERNAL_SERVER_ERROR, an
  // unrecognised shape — is treated as transport. Both classes resync today,
  // so the default only has to be the one that is safe to be wrong about.
  return "transport";
}

function emitError(kind, error) {
  for (const listener of errorListeners) {
    listener(kind, error);
  }
}

async function send(rpc, op) {
  const controller = new AbortController();
  inFlightAbort = controller;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CALL_TIMEOUT_MS);
  try {
    return { result: await rpc.submitOp({ op }, { signal: controller.signal }) };
  } catch (error) {
    return { error, timedOut };
  } finally {
    clearTimeout(timer);
    if (inFlightAbort === controller) inFlightAbort = null;
  }
}

async function drain() {
  // One loop per epoch. A loop orphaned by `reset()` no longer blocks the new
  // one, however long it stays parked on its await.
  if (drainingEpoch === epoch) return;
  const myEpoch = epoch;
  drainingEpoch = myEpoch;
  let failure = null;
  try {
    while (buffer.length > 0 && epoch === myEpoch) {
      const rpc = transport;
      if (rpc === null) {
        // Dropped rather than held: see "Disconnected" in the module header.
        buffer = [];
        break;
      }
      const entry = buffer[0];
      inFlightEpoch = myEpoch;
      const outcome = await send(rpc, entry.op);
      // `reset()` ran while we were on the wire — the buffer we were draining
      // no longer exists, so neither the shift nor the generation apply, and
      // the failure describes a queue nobody is waiting on any more.
      if (epoch !== myEpoch) break;
      inFlightEpoch = null;
      if (outcome.error !== undefined) {
        buffer = [];
        failure = outcome;
        break;
      }
      buffer.shift();
      if (typeof outcome.result?.generation === "number") {
        generation = outcome.result.generation;
      }
    }
  } finally {
    if (inFlightEpoch === myEpoch) inFlightEpoch = null;
    if (drainingEpoch === myEpoch) drainingEpoch = null;
  }

  // Reported with the queue IDLE — AFTER the loop released `drainingEpoch`, so
  // a listener is free to submit (or to take the transport away, as the repair
  // does) without racing the loop it is being called from.
  if (failure !== null) {
    emitError(classify(failure.error, failure.timedOut), failure.error);
  }
}

/**
 * Enqueue one op for the backend.
 *
 * Silently ignored while a server->client push is being applied (that op is
 * the backend's own, echoing it back would double-apply it) and while there is
 * no transport.
 */
export function submitOp(op) {
  if (isRemoteOrigin()) return;
  if (transport === null) return;

  const key = coalesceKey(op);
  if (key !== null) {
    if (!mergeInto(key, op)) buffer.push({ key, op });
    schedule();
    return;
  }
  buffer.push({ key: null, op });
  flush();
}

/**
 * Install (or remove) the ORPC client the queue submits through. Passing
 * `null` puts the queue back into drop-everything mode.
 */
export function setTransport(rpc) {
  transport = rpc ?? null;
  transportEpoch += 1;
  if (transport !== null && buffer.length > 0) flush();
}

/** The transport currently installed, or `null`. */
export function getTransport() {
  return transport;
}

/**
 * A token identifying the current transport INSTALLATION (see `transportEpoch`).
 * Capture it right after a `setTransport` call and compare before undoing that
 * call: an unchanged token means nobody else has installed a transport since.
 */
export function getTransportEpoch() {
  return transportEpoch;
}

/** Record the backend's commit counter (from the handshake or a resync). */
export function setGeneration(next) {
  generation = next;
}

/** The last generation the backend reported, or `null` before the handshake. */
export function getGeneration() {
  return generation;
}

/**
 * Drop everything buffered and forget the generation.
 *
 * Called on disconnect/kick: those ops describe edits made against a state the
 * next connection will re-derive from scratch via `openDiagram`.
 */
export function reset() {
  clearTimers();
  buffer = [];
  generation = null;
  // Bumping the epoch orphans the running drain loop; aborting releases the
  // call it is parked on so the orphan does not outlive the socket.
  epoch += 1;
  if (inFlightAbort !== null) {
    inFlightAbort.abort();
    inFlightAbort = null;
  }
}

/**
 * Subscribe to submit failures: `(kind, error)` where `kind` is
 * `"application"` or `"transport"`. Returns an unsubscribe function.
 */
export function onError(listener) {
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

// NO SUCCESS SIGNAL. There used to be an `onDrained` ("the buffer emptied with
// everything committed"), and its only purpose was to let the owner tell "my
// repair went through" from "my repair was refused too" back when the repair
// was itself a `submitOp` riding this queue. Since the repair became a
// `pullDiagram`, its own promise answers that question exactly, so the callback
// was dead weight with a rationale that no longer described anything.
