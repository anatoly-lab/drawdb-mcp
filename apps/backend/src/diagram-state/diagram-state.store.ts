import type { DiagramState } from "@drawdb-mcp/diagram-core";

/**
 * DI token for the {@link DiagramStateStore} implementation.
 *
 * A string token (not a Symbol) so a mis-wired provider fails with a readable
 * "Nest can't resolve DIAGRAM_STATE_STORE" instead of "Symbol(...)".
 */
export const DIAGRAM_STATE_STORE = "DIAGRAM_STATE_STORE";

/**
 * The persistence seam for the backend's diagram state.
 *
 * Deliberately tiny: this is a SNAPSHOT store, **not** the mutation API. All
 * mutation goes through `DiagramStateService.apply()` (validate -> reduce ->
 * persist); the store only ever sees whole, already-valid states. That keeps
 * the swap to Redis/Postgres (planned for v2/v3) a two-method job with no
 * domain logic to re-implement.
 *
 * ## Contract
 *
 * - **Single writer.** `DiagramStateService` serialises every call through one
 *   promise-chain queue, so an implementation never sees overlapping `save`s
 *   and never has to merge. No optimistic-concurrency token is needed (and
 *   none is offered) as long as exactly one process owns the state — which is
 *   the deployment model today: one backend, one GUI.
 * - **Whole-snapshot semantics.** `save` replaces the stored state outright;
 *   there are no partial writes, no diffs and no op log. A store that wants
 *   history must derive it from consecutive snapshots.
 * - **`load` is called once**, on module init. `null` means "nothing stored
 *   yet" and the service starts from `createEmptyState()`. A store that is
 *   unreachable should REJECT rather than return `null`, so boot fails loudly
 *   instead of silently discarding a persisted diagram.
 * - **Rejections are propagated to the caller** of the MCP tool, and the
 *   service leaves its in-memory state untouched when a `save` rejects (it
 *   commits only after the store confirms) — the two can never diverge.
 * - **No aliasing.** The state handed to `save` is structurally shared with
 *   the service's live state; an implementation must not mutate it.
 * - **Both methods MUST settle.** Neither may hang: `save` runs INSIDE the
 *   service's single-writer queue, so a promise that never settles wedges
 *   every subsequent write (and `load` hanging wedges module init, i.e. boot).
 *   There is deliberately NO timeout in the service today — the in-memory
 *   store cannot hang, and a timeout whose expiry left the store mid-write
 *   would break the "state and store never diverge" invariant it exists to
 *   protect.
 *
 *   NOTE FOR THE NEXT IMPLEMENTER: a network-backed store (Redis/Postgres)
 *   MUST NOT land without a service-level timeout landing with it, plus a
 *   decision on what a timed-out write means for the in-memory state. Treat
 *   that as part of the store's change, not a follow-up.
 */
export interface DiagramStateStore {
  /** The persisted snapshot, or `null` when nothing has been stored yet. */
  load(): Promise<DiagramState | null>;

  /** Replace the persisted snapshot. Must not mutate `state`. */
  save(state: DiagramState): Promise<void>;
}
