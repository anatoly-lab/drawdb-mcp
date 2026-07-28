/**
 * What the client DOES with an `openDiagram` verdict.
 *
 * Pure, and deliberately separated from `SyncBridge`: the decision is the one
 * place where "who owns the document" is encoded, it is a single branch, and
 * getting it backwards silently deletes the user's work. A branch like that
 * belongs somewhere it can be asserted directly instead of only through a
 * mounted React tree and a live socket.
 *
 * ## The rule
 *
 * The server answers `adopted` (it had no session; the offer became the
 * authoritative state) or `pull` (it already had one; here is its state).
 *
 *   - `adopted` -> KEEP. The server took what this tab offered, so the tab is
 *     already showing the authoritative document.
 *   - `pull`    -> ADOPT. The server is holding a session this tab did not
 *     create, and since chunk 5 phase 3 that state is the SOURCE OF TRUTH: MCP
 *     tools apply their ops to it directly, whether or not any browser was
 *     connected at the time. A freshly-loaded tab's IndexedDB copy is, by
 *     construction, the one that may be behind.
 *
 * PHASE 2 ANSWERED `pull` WITH A RE-PUSH, and that was right at the time: the
 * tools drove the GUI directly and their pushes were echo-suppressed, so the
 * backend's copy was incomplete by construction and adopting it would have
 * deleted exactly the entities the AI had just created. Routing the tools
 * through `DiagramStateService` is what removed that hole — the backend's copy
 * is now the complete one, and adopting is the whole point of the handshake.
 *
 * ## An unrecognised verdict FAILS LOUD
 *
 * Both usable answers are named explicitly, so a third one means this client
 * and the server disagree about the protocol. Neither fallback is safe to
 * guess: adopting would replace the user's document on the strength of a
 * message we did not understand, and keeping would leave the tab silently
 * diverging from an authoritative backend. Throwing lands in `SyncBridge`'s
 * existing "handshake failed" path — the transport is never installed, the tab
 * does not sync, and the reason is on the console — which is the same,
 * already-handled, non-destructive degradation as an `openDiagram` that
 * rejected outright.
 */

/** Keep what the editor is already showing (the server took our offer). */
export const HANDSHAKE_KEEP = "keep";
/** Replace the editor's document with the server's (the server owns it). */
export const HANDSHAKE_ADOPT = "adopt";

/**
 * @param outcome the `openDiagram` result: `{ mode: "adopted" | "pull",
 *   generation, state? }`.
 * @returns `{ action, generation }`, plus `state` when the action is ADOPT.
 * @throws if the outcome carries no usable generation (the caller must not
 *   install a transport against a session it cannot version), if a `pull`
 *   arrives without the state it is supposed to carry, or if the verdict is
 *   not one this client knows.
 */
export function planHandshake(outcome) {
  if (!outcome || typeof outcome.generation !== "number") {
    throw new Error("openDiagram returned no generation");
  }
  if (outcome.mode === "adopted") {
    return { action: HANDSHAKE_KEEP, generation: outcome.generation };
  }
  if (outcome.mode === "pull") {
    // A `pull` with no state is not an adoptable answer, and treating a
    // missing state as an empty diagram would wipe the editor.
    if (!outcome.state || typeof outcome.state !== "object") {
      throw new Error("openDiagram answered `pull` without a state");
    }
    return { action: HANDSHAKE_ADOPT, generation: outcome.generation, state: outcome.state };
  }
  throw new Error(`openDiagram returned an unrecognised verdict: ${String(outcome.mode)}`);
}
