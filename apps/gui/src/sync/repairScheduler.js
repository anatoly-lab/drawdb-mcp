/**
 * WHEN to run a repair — the pure half of `SyncBridge`'s repair path.
 *
 * Split out for the same reason as ./handshake.js: it is a small state machine
 * whose wrong answers are silent and expensive, and it was previously only
 * reachable through a mounted React tree, a live socket and two timers. Here it
 * is three inputs and three outcomes, and it can be asserted directly.
 *
 * ## The rules
 *
 * 1. A repair is already SCHEDULED -> ignore. That trailing repair reads the
 *    authoritative state at fire time, so it covers this failure too.
 * 2. A repair is already IN FLIGHT -> schedule a trailing one a full window
 *    out. NEVER run now. Two overlapping pulls are not merely wasteful: the
 *    repair BORROWS the op queue's transport for the duration, so a second one
 *    starting mid-flight would borrow `null`, and putting `null` back would
 *    leave the tab connected-but-never-submitting. That bug is the reason this
 *    rule is stated first and tested hardest.
 * 3. Otherwise, honour the floor: run immediately if the last repair is at
 *    least `minIntervalMs` old, else schedule for the remainder.
 *
 * ## Why the same function serves both entry points
 *
 * An error arriving and a trailing timer firing ask the identical question. The
 * timer passes `pending: false` — it IS the pending repair, consuming its own
 * slot — so rule 1 falls through and rule 2 still protects it. That is exactly
 * the re-check a timer must do: the world can have changed in the seconds it
 * slept, and firing blind is how overlapping repairs happened.
 */

/** Do nothing: a scheduled repair already covers this. */
export const REPAIR_IGNORE = "ignore";
/** Start a repair now. */
export const REPAIR_RUN = "run";
/** Arm a trailing repair; the plan carries `delayMs`. */
export const REPAIR_SCHEDULE = "schedule";

/**
 * @param state.pending      a trailing repair is already armed.
 * @param state.inFlight     a repair's pull is on the wire right now.
 * @param state.sinceMs      milliseconds since the last repair STARTED.
 * @param state.minIntervalMs the coalescing floor.
 * @returns `{ action }`, plus `delayMs` when the action is SCHEDULE.
 */
export function planRepair({ pending, inFlight, sinceMs, minIntervalMs }) {
  if (pending) return { action: REPAIR_IGNORE };
  // A full window rather than the remaining floor: the point is to land AFTER
  // the in-flight pull has settled, and its duration is unknown (it is bounded
  // by a timeout, not by the floor). Re-checked again when the timer fires.
  if (inFlight) return { action: REPAIR_SCHEDULE, delayMs: minIntervalMs };
  if (sinceMs >= minIntervalMs) return { action: REPAIR_RUN };
  return { action: REPAIR_SCHEDULE, delayMs: minIntervalMs - sinceMs };
}
